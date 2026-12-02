import { expect, it, vi } from 'vitest'
import { appStore } from '../app/app-store.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { applyReceiptInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { setupQueue, scope, student_id } from '../ops/ledger-test-support.js'
import { saveClassState, saveDeviceSetting, getDeviceSetting, runStorageTransaction } from '../storage/queue-storage.js'
import { saveStudentStatus } from '../student-mode/student-mode-data.js'
import { modeKey } from '../student-mode/student-mode-session.js'

const queue = setupQueue()
const target = { task_id: '測試作業', student_id }
const date = () => machineDate(formatDeviceDate(new Date()))
const submission = (status = 'pending', rev = 1, last_op_id) => ({
  entity: 'submission', key: target, rev, last_op_id, value: { status, assignment_active: true },
})

async function enter(id = '本次點收') {
  await saveDeviceSetting(queue.db, modeKey, { ...scope, id, status: 'active' })
  await saveClassState(queue.db, scope, { listedOnServer: true })
  await queue.seed(
    { entity: 'task', key: { task_id: target.task_id }, rev: 1, value: { due_on: date(), title: '測試作業' } },
    { entity: 'student', key: { student_id }, rev: 1, value: { enrollment_status: 'enrolled' } },
    submission(),
  )
  return id
}

function save(modeId, shown, status, viewIsCurrent = () => true) {
  return saveStudentStatus(queue.db, scope, { ...target, status }, {
    modeId, shown, date: date(), team: null, viewIsCurrent,
  })
}

it('學生只送帶版本的 OP-14，舊 OP-16／17 輸入仍核對原 ID', async () => {
  for (const type of ['confirmation.confirm', 'confirmation.reject']) {
    expect(await queue.create(type, { confirmation_id: '' }))
      .toMatchObject({ kind: 'invalid_input', field: 'confirmation_id' })
  }
  expect(await queue.list()).toEqual([])
  const modeId = await enter()
  const view = vi.spyOn(appStore, 'getState').mockReturnValue({ db: queue.db, scope })
  try {
    expect((await save(modeId, { status: 'pending', rev: 1, pendingOp: null }, 'missing')).operation)
      .toMatchObject({ type: 'submission.set_status', expect: { rev: 1 }, payload: { ...target, status: 'missing' } })
    const [operation] = await queue.list()
    expect(operation.payload).not.toHaveProperty('only_if_no_proposal')
    expect(operation).not.toHaveProperty('checkinRound')
  } finally {
    view.mockRestore()
  }
})

it('同一個已顯示版本並發只保存一次，版本變更仍保留原單及所有權', async () => {
  const modeId = await enter()
  const view = vi.spyOn(appStore, 'getState').mockReturnValue({ db: queue.db, scope })
  try {
    const shown = { status: 'pending', rev: 1, pendingOp: null }
    expect(await save(modeId, shown, 'missing', () => false)).toMatchObject({ kind: 'stale' })
    expect(await queue.list()).toEqual([])
    const results = await Promise.all([save(modeId, shown, 'missing'), save(modeId, shown, 'late')])
    expect(results.map(result => result.kind).sort()).toEqual(['created', 'stale'])
    const [original] = await queue.list()
    const fresh = { status: original.payload.status, rev: 1, pendingOp: original.op_id }
    const next = await save(modeId, fresh, 'pending')
    expect(next.operation.expect).toEqual({ after_op: original.op_id })
    await queue.seed(submission('on_time', 2, '老師已記'))
    expect(await save(modeId, fresh, 'late')).toMatchObject({ kind: 'stale' })
    expect(await queue.list()).toEqual([original, next.operation])
    expect((await getDeviceSetting(queue.db, modeKey)).submissionOperations)
      .toEqual([original.op_id, next.operation.op_id])
  } finally {
    view.mockRestore()
  }
})

it('護照更正使用所見版本且產生新操作，舊結果留作操作證據', async () => {
  await enter()
  await queue.seed(submission('missing', 2, '學生原筆'))
  await runStorageTransaction(queue.db, RECEIPT_APPLY_STORES, 'readwrite', tx => applyReceiptInTransaction(tx, scope, {
    status: 'committed', class_seq: 1, changes: [{ ...submission('missing', 2, '學生原筆'), prev_rev: 1 }],
  }))
  const result = await queue.create('submission.set_status', { ...target, status: 'late' })
  expect(result).toMatchObject({ kind: 'created', operation: {
    expect: { rev: 2 }, payload: { ...target, status: 'late' },
  } })
  expect(result.operation.op_id).not.toBe('學生原筆')
  expect((await queue.project()).rows.find(row => row.entity === 'submission'))
    .toMatchObject({ rev: 2, last_op_id: '學生原筆', value: { status: 'late' } })
})
