import { describe, expect, it, vi } from 'vitest'
import { createReadSync } from '../read/read-sync.js'
import { classes, connection, deferred, http, incremental, login, now, scope, singlePage, state, testDatabase,
  transactionPage } from '../read/read-fixtures.test-helper.js'
import * as storage from './queue-storage.js'
import { withScopeLogin } from '../session/login-identity.js'
import { buildCreateOperation, noTargets } from '../ops/registry.js'
import { modeKey } from '../student-mode/mode-key.js'
import { lookupOperations } from '../sender/lookup.js'
import { sendCancellation } from '../sender/cancellation.js'
import { writeReceipts } from '../sender/sender-storage.js'
import { applyReceiptInTransaction, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES, listConfirmedRows } from '../data/confirmed-data.js'

const second = { accountId: scope.accountId, classId: '測試02' }
const foreign = { accountId: '測試02', classId: scope.classId }
const snapshot = (db, target = scope) => storage.readLocalClassClear(db, target)
const clear = async (db, target = scope) => storage.clearLocalClass(db, target, await snapshot(db, target))
const table = (db, name) => storage.runStorageTransaction(db, name, 'readonly', tx =>
  storage.requestResult(tx.objectStore(name).getAll()))
async function setup() {
  const db = await testDatabase()
  await storage.saveAccountSetting(db, scope.accountId, 'teacherPin', { status: 'unset' })
  await storage.saveClassState(db, scope, { classSummary: { name: '測試01' } })
  return db
}

describe('單班清除交易', () => {
  it('同數換項及 PIN 鎖代次攔下確認', async () => {
    const db = await setup()
    await storage.saveDraft(db, scope, '測試01', true)
    const opened = await snapshot(db)
    expect(opened.summary.total).toBe(1)
    await storage.deleteDraft(db, scope, '測試01')
    await storage.saveDraft(db, scope, '測試02', true)
    const changed = await storage.clearLocalClass(db, scope, opened)
    expect(changed.kind).toBe('changed')
    expect(changed.snapshot.summary.total).toBe(1)
    expect(await storage.getDraft(db, scope, '測試02')).toBe(true)
    await storage.saveDeviceSetting(db, 'teacherPinPermission', { accountId: scope.accountId, epoch: '測試02' })
    expect((await storage.clearLocalClass(db, scope, changed.snapshot)).kind).toBe('stale')
    expect(await storage.getDraft(db, scope, '測試02')).toBe(true)
  })

  it('所有班級區只刪完整帳班，故障回滾，兩個同時確認只有一個成功', async () => {
    const db = await setup()
    const stores = storage.CLASS_DATA_STORES
    await storage.runStorageTransaction(db, stores, 'readwrite', async tx => {
      let number = 0
      for (const target of [scope, second, foreign]) {
        number++
        for (const name of stores) {
          if (name === 'classState') continue
          await storage.requestResult(tx.objectStore(name).put({ ...target, op_id: '測試0' + number,
            draftId: '測試01', entity: 'class', entityKey: '測試01', client_seq: 1, transaction_id: '測試01' }))
        }
      }
    })
    const opened = await snapshot(db)
    const original = db.transaction.bind(db)
    const before = await Promise.all(stores.map(name => table(db, name)))
    db.transaction = (...args) => {
      const tx = original(...args)
      if (args[1] === 'readwrite') {
        const get = tx.objectStore.bind(tx)
        tx.objectStore = name => {
          const store = get(name)
          if (name === 'readTransactions') store.delete = () => { throw new Error('測試故障') }
          return store
        }
      }
      return tx
    }
    await expect(storage.clearLocalClass(db, scope, opened)).rejects.toThrow('測試故障')
    db.transaction = original
    expect(await Promise.all(stores.map(name => table(db, name)))).toEqual(before)
    const kind = await Promise.all([storage.clearLocalClass(db, scope, opened), storage.clearLocalClass(db, scope, opened)])
    expect(kind.map(item => item.kind)).toEqual(['cleared', 'stale'])
    for (const name of stores.filter(name => name !== 'classState')) {
      expect(await table(db, name)).toEqual(before[stores.indexOf(name)].filter(item =>
        item.accountId !== scope.accountId || item.classId !== scope.classId))
    }
    expect(await storage.getLocalLogin(db)).toEqual(login)
  })

  it('清除後晚到送出序號不能帶起補讀或重建班級', async () => {
    const db = await setup()
    await clear(db)
    const applier = { stores: RECEIPT_APPLY_STORES, applyReceipt: applyReceiptInTransaction,
      observeSubmitSequence: observeSubmitSequenceInTransaction }
    const result = await writeReceipts(db, scope, { actions: [], submitClassSeq: 999 }, applier, now)
    expect(result.read).toBeUndefined()
    expect(await storage.getClassState(db, scope)).toMatchObject({ seenSeq: 0, appliedSeq: 0 })
  })

  it('重選同班的新操作經共用建構器使用新序號，舊工作階段仍被拒絕', async () => {
    const db = await setup()
    const create = buildCreateOperation([{ type: '測試操作', prepare: payload => ({ payload }), describeTargets: noTargets }])
    const options = { now, randomUUID: () => '00000000-0000-4000-8000-000000000001' }
    const old = withScopeLogin({ ...scope }, login)
    await clear(db)
    expect(await create(db, old, '測試操作', {}, options)).toMatchObject({ kind: 'storage_error', code: 'STALE_CLASS' })
    const { clearGeneration } = await storage.getClassState(db, scope)
    const current = withScopeLogin({ ...scope, clearGeneration }, login)
    expect(await create(db, current, '測試操作', {}, options)).toMatchObject({
      kind: 'created', operation: { client_seq: 1 },
    })
  })

  it('混合待送、需要處理、點收草稿、兩輪復原及未知草稿依原 ID 去重', async () => {
    const db = await setup()
    const queue = ['queued', 'sending', 'paused', 'cancelling'].map((status, index) => ({
      ...scope, status, op_id: '測試待送' + index, client_seq: index + 1,
      ...(status === 'cancelling' && { cancelCode: 'CLASS_FORBIDDEN' }),
    }))
    const draft = (draftId, draft) => ({ ...scope, draftId, draft })
    const waiting = opId => ({ opId, abandonRequested: true, original: { phase: 'committed' } })
    await storage.runStorageTransaction(db, ['queuedOps', 'needsAttention', 'checkInDrafts', 'checkInHistory'], 'readwrite', async tx => {
      for (const row of queue) await storage.requestResult(tx.objectStore('queuedOps').put(row))
      for (const op_id of [queue[0].op_id, '測試處理']) {
        await storage.requestResult(tx.objectStore('needsAttention').put({ ...scope, op_id }))
      }
      for (const row of [
        draft(JSON.stringify(['teacher-checkin', '測試作業']), { taskId: '測試作業', generation: '測試01' }),
        draft('task-overview-restore', { [queue[0].op_id]: '測試作業' }),
        draft('village-history-restore', []),
        draft('測試未知', {}),
      ]) await storage.requestResult(tx.objectStore('checkInDrafts').put(row))
      await storage.requestResult(tx.objectStore('checkInHistory').put({
        ...scope, rows: [waiting('測試歷史01')], outstanding: [waiting(queue[0].op_id)],
        otherRounds: [{ rows: [{ ...waiting('測試已完成'), undo: { phase: 'committed' } }],
          outstanding: [waiting('測試歷史02')] }],
      }))
    })
    expect((await snapshot(db)).summary).toMatchObject({
      total: 9, queue: 4, attention: 1, checkin: 1, restore: 2, other: 1, inFlight: true, forbidden: true,
    })
  })

  it('停掉清除帳班的學生模式並保留其他裝置設定', async () => {
    const db = await setup()
    const mode = { ...scope, status: 'active', id: '測試01' }
    await storage.saveDeviceSetting(db, modeKey, mode)
    await storage.saveDeviceSetting(db, '測試裝置設定', true)
    await clear(db)
    expect((await storage.getDeviceSetting(db, modeKey))?.status).not.toBe('active')
    expect(await storage.getDeviceSetting(db, '測試裝置設定')).toBe(true)
  })

  it('清除後持舊班工作階段的草稿不能重建，新工作階段可保存', async () => {
    const db = await setup()
    expect((await clear(db)).kind).toBe('cleared')
    await expect(storage.saveDraft(db, scope, '測試01', {})).rejects.toMatchObject({ code: 'STALE_CLASS' })
    const { clearGeneration } = await storage.getClassState(db, scope)
    await storage.saveDraft(db, { ...scope, clearGeneration }, '測試02', true)
    expect(await table(db, 'checkInDrafts')).toEqual([{ ...scope, draftId: '測試02', draft: true }])
  })
})

describe('清除與晚到原操作回應', () => {
  it.each(['查詢', '放棄'])('%s 的登入失效回應不能干擾重選的同班', async endpoint => {
    const db = await setup()
    const sent = deferred()
    const response = deferred()
    const opId = '00000000-0000-4000-8000-000000000001'
    const create = buildCreateOperation([{ type: '測試操作', prepare: payload => ({ payload }), describeTargets: noTargets }])
    const options = { now, randomUUID: () => opId }
    const old = withScopeLogin({ ...scope }, login)
    await create(db, old, '測試操作', {}, options)
    const cancelling = endpoint === '放棄'
    if (cancelling) await storage.runStorageTransaction(db, ['queuedOps', 'localLogin', 'classState'], 'readwrite', tx =>
      storage.updateOperationInTransaction(tx, old, opId, { status: 'cancelling', nextAttemptAt: 0 }))
    const context = {
      db, transport: { send: async request => { sent.resolve(request); return response.promise } }, clock: { now },
      receiptApplier: { stores: RECEIPT_APPLY_STORES }, markRequiresLogin: vi.fn(), markClassRequiresLogin: vi.fn(),
      onReadNeeded: vi.fn(), onReceipt: vi.fn(), onSettled: vi.fn(),
    }
    const pending = cancelling ? sendCancellation(context, old, opId, new AbortController().signal)
      : lookupOperations(context, old, [opId])
    expect((await sent.promise).path).toEqual('/api/v2/ops/' + (cancelling ? 'cancel' : 'lookup'))
    await clear(db)
    const { clearGeneration } = await storage.getClassState(db, scope)
    const current = withScopeLogin({ ...scope, clearGeneration }, login)
    expect(await create(db, current, '測試操作', { fresh: true }, options)).toMatchObject({ kind: 'created' })
    response.resolve(http({ error: { code: 'AUTH_EXPIRED' } }, 401))
    await pending
    expect(await storage.getLocalLogin(db)).toEqual(login)
    expect(await storage.listOperations(db, current)).toMatchObject([{ op_id: opId, payload: { fresh: true } }])
    for (const callback of [context.markRequiresLogin, context.markClassRequiresLogin, context.onReadNeeded,
      context.onReceipt, context.onSettled]) expect(callback).not.toHaveBeenCalled()
  })
})

describe('清除與晚到讀取', () => {
  for (const [label, method, responses, body] of [
    ['整班', 'readFull', [], singlePage],
    ['增量', 'readChanges', [], incremental],
    ['游標', 'readFull', [state], transactionPage],
    ['清單', 'readClasses', [], classes],
  ]) {
    it.each([false, true])(label + '的舊回應不能寫回清除帳班（已重選：%s）', async reentered => {
      const db = await setup()
      const response = deferred()
      const sent = deferred()
      const transport = connection(...responses, response.promise)
      const request = transport.send
      transport.send = async (...args) => {
        if (request.mock.calls.length === responses.length) sent.resolve()
        return request(...args)
      }
      const reader = createReadSync({ db, transport, now })
      const pending = reader[method](method === 'readClasses' ? scope.accountId : scope)
      await sent.promise
      await clear(db)
      const cleared = await storage.getClassState(db, scope)
      expect(cleared).not.toHaveProperty('classSummary')
      expect(await listConfirmedRows(db, scope)).toEqual([])
      if (reentered) {
        const current = withScopeLogin({ ...scope, clearGeneration: cleared.clearGeneration }, login)
        const freshBody = { ...singlePage, class_seq: 203,
          rows: singlePage.rows.filter(row => row.entity === 'class').map(row => ({
            ...row, value: { ...row.value, name: '測試重選村莊' },
          })),
        }
        const fresh = createReadSync({ db, transport: connection(freshBody), now })
        expect(await fresh.readFull(current)).toMatchObject({ kind: 'success', classSeq: 203 })
      }
      const before = await Promise.all([
        listConfirmedRows(db, scope), table(db, 'readTransactions'), storage.getClassState(db, scope),
      ])
      response.resolve(body)
      await pending
      expect(await Promise.all([
        listConfirmedRows(db, scope), table(db, 'readTransactions'), storage.getClassState(db, scope),
      ])).toEqual(before)
    })
  }
})
