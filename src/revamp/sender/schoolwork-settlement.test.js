import { afterEach, expect, test, vi } from 'vitest'
import { HISTORY_STORE, readCheckinHistory, saveCheckinHistory } from '../checkin-result/result-storage.js'
import * as correction from '../correction/correction-results.js'
import { scope, setupQueue } from '../ops/ledger-test-support.js'
import { runStorageTransaction, saveDraft } from '../storage/queue-storage.js'
import { schoolworkSettlementObserver } from './schoolwork-settlement.js'
import { registerSettlementObserver, writeReceipts } from './sender-storage.js'

const queue = setupQueue()
const taskId = '測試作業'
const studentId = '測試學生'
const applier = { stores: [], applyReceipt: async () => ({ sequence: 'next' }) }

afterEach(() => {
  registerSettlementObserver()
  vi.restoreAllMocks()
})

async function seedCheckin() {
  const { operation } = await queue.create('submission.set_status', {
    task_id: taskId, student_id: studentId, status: 'missing',
  })
  await runStorageTransaction(queue.db, [HISTORY_STORE], 'readwrite', tx =>
    saveCheckinHistory(tx, scope, {
      taskId, date: '2026-11-28', title: taskId, penalty: { amount: 20 },
      people: [{ id: studentId, seat: 1, name: '村民', status: 'pending' }],
    }, [operation]))
  registerSettlementObserver(schoolworkSettlementObserver)
  return operation.op_id
}

async function settleCheckin(opId) {
  const receipt = { op_id: opId, status: 'committed', code: 'OK',
    result: { noop: true, transactions: [], effects_added: [], effects_reversed: [] }, changes: [] }
  await writeReceipts(queue.db, scope, {
    actions: [{ op_id: opId, type: 'remove', receipt, code: receipt.code }],
  }, applier, Date.now)
}

async function expectSettled(opId) {
  expect((await readCheckinHistory(queue.db, scope)).round.rows).toMatchObject([
    { opId, original: { phase: 'committed' } },
  ])
  expect(await queue.list()).toEqual([])
}

test('訂正結案拋出例外時，點收仍寫入結果並移出待送', async () => {
  const opId = await seedCheckin()
  const observe = vi.spyOn(correction, 'observeCorrectionSettlement').mockRejectedValue(new Error('測試訂正結案例外'))
  await settleCheckin(opId)
  expect(observe).toHaveBeenCalledOnce()
  await expectSettled(opId)
})

test('訂正結案的 IndexedDB 請求失敗時，點收仍可提交', async () => {
  const opId = await seedCheckin()
  const draft = { accountId: scope.accountId, classId: scope.classId, draftId: 'correction-results', draft: [] }
  await saveDraft(queue.db, scope, draft.draftId, draft.draft)
  const get = IDBObjectStore.prototype.get
  const failedRead = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (key) {
    if (this.name === correction.CORRECTION_RESULT_STORE) {
      // 刻意新增相同主鍵，使請求發出會中止交易的 ConstraintError。
      return this.add(draft)
    }
    return get.call(this, key)
  })
  await settleCheckin(opId)
  failedRead.mockRestore()
  await expectSettled(opId)
  expect(await correction.readCorrectionResults(queue.db, scope)).toEqual([])
})

test.each([
  ['草稿非陣列', { rows: [] }],
  ['草稿內有無效批次', [{ rows: [null] }]],
])('本機訂正%s時，點收照常結案且重讀可略過毀損資料', async (_case, draft) => {
  const opId = await seedCheckin()
  await saveDraft(queue.db, scope, 'correction-results', draft)
  await settleCheckin(opId)
  await expectSettled(opId)
  expect(await correction.readCorrectionResults(queue.db, scope)).toEqual([])
  expect(await correction.queueAutomaticCorrectionUndos(queue.db, scope.accountId)).toBe(false)
})
