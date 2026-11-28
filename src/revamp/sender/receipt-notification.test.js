import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { listConfirmedRows } from '../data/confirmed-data.js'
import { createOperations, listOperations, requestResult, runStorageTransaction } from '../storage/queue-storage.js'
import { lookupOperations } from './lookup.js'
import { fixture, http, scope, until } from './settlement-fixtures.test-helper.js'

const type = 'duty.pay'
const date = '2026-11-15'
const result = {
  noop: true, transactions: [], effects_added: [], effects_reversed: [],
  paid: [], skipped: [{ date, student_id: '測試學生', reason: 'legacy_period' }],
}
let f

beforeEach(async () => {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  f = await fixture()
})
afterEach(async () => {
  await f.close()
  vi.unstubAllGlobals()
})

async function settle(path, { status = 'committed', onReceipt } = {}) {
  const [{ op_id }] = await createOperations(f.db, scope, [{ type, payload: { date } }])
  const receipt = {
    op_id, status, code: status === 'committed' ? 'OK' : 'INVALID_TRANSITION',
    replayed: path === 'lookup', class_seq: status === 'committed' ? 1 : null,
    committed_at: status === 'committed' ? new Date(f.clock.now()).toISOString() : null,
    changes: [], warnings: [], result,
  }
  if (path === 'lookup') {
    f.context.transport.send.mockResolvedValueOnce(http({ server_time: new Date(f.clock.now()).toISOString(), results: [{ ...receipt, op_type: type }] }))
    await lookupOperations({ ...f.context, onReceipt }, scope, [op_id])
  } else {
    f.context.transport.send.mockResolvedValueOnce(http({ server_time: new Date(f.clock.now()).toISOString(), receipts: [receipt], class_seq: 1 }))
    f.start({ onReceipt })
    await until(f.clock.sleeping)
  }
  return op_id
}

it.each(['submit', 'lookup'])('%s 成立寫入後通知一次，收據內容只留在記憶體', async path => {
  const onReceipt = vi.fn(() => listOperations(f.peer, scope))
  const op_id = await settle(path, { onReceipt })
  expect(onReceipt.mock.calls).toEqual([[{ ...scope, op_id, type, result }]])
  expect(await onReceipt.mock.results[0].value).toEqual([])
  expect(await listConfirmedRows(f.peer, scope)).toEqual([])
  const stores = [...f.db.objectStoreNames]
  const stored = await runStorageTransaction(f.peer, stores, 'readonly', tx =>
    Promise.all(stores.map(name => requestResult(tx.objectStore(name).getAll()))),
  )
  expect(JSON.stringify(stored)).not.toContain('legacy_period')
  expect(f.context.onSettled.mock.calls).toEqual(path === 'lookup'
    ? [[{ ...scope, op_id, outcome: 'already_settled' }]] : [])
})

it.each(['submit', 'lookup'])('%s 拒絕不通知', async path => {
  const onReceipt = vi.fn()
  await settle(path, { status: 'rejected', onReceipt })
  expect(await listOperations(f.peer, scope)).toEqual([])
  expect(onReceipt).not.toHaveBeenCalled()
})

it.each(['submit', 'lookup'])('%s 無訂閱仍能成立', async path => {
  await settle(path)
  expect(await listOperations(f.peer, scope)).toEqual([])
})

it.each(['submit', 'lookup'])('%s 寫入回滾時不通知', async path => {
  const onReceipt = vi.fn()
  f.context.receiptApplier.applyReceipt.mockImplementationOnce(() => { throw new Error('模擬寫入失敗') })
  const op_id = await settle(path, { onReceipt })
  expect(await listOperations(f.peer, scope)).toMatchObject([{ op_id }])
  expect(onReceipt).not.toHaveBeenCalled()
})
