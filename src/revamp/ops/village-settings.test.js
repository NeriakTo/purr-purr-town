import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { createOperation, createOperationBatch, projectors } from './index.js'
import { openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'

const scope = { accountId: '測試帳號', classId: '測試班' }
const options = { randomUUID, now: Date.now }

async function withQueue(work) {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    await work(db)
  } finally {
    db.close()
  }
}

test('新增職務與空指派依序建立，第二筆以第一筆為版本', () => withQueue(async db => {
  const job_id = randomUUID()
  const result = await createOperationBatch(db, scope, [
    { type: 'job.save', input: { job_id, title: '班長', salary: 0, cycle: 'weekly' } },
    { type: 'job.set_assignees', input: { job_id, student_ids: [] } },
  ], options)
  expect(result.kind).toBe('created')
  expect(result.operations).toMatchObject([
    { expect: { rev: 0 }, payload: { job_id, title: '班長', salary: 0, cycle: 'weekly' } },
    { expect: { after_op: result.operations[0].op_id }, payload: { job_id, student_ids: [] } },
  ])
}))

test('停用值日職務同步預估清掉指定，重新啟用保留名單', () => {
  const operation = { payload: { job_id: '既有職務' } }
  expect(projectors['job.retire']?.(operation, entity =>
    entity === 'job' ? { assignee_ids: ['原村民'] } : { value: '既有職務' })).toEqual([
    { entity: 'job', key: { job_id: '既有職務' }, value: { disabled: true } },
    { entity: 'setting', key: { key: 'dutyJobId' }, value: { value: null } },
  ])
  expect(projectors['job.save'](operation, () => ({ assignee_ids: ['原村民'] }))[0].value)
    .toMatchObject({ disabled: false, assignee_ids: ['原村民'] })
})

test.each([
  ['taskTypes', ['作業']],
  ['semesterPeriods', { final: { start: '2026-11-15', end: null } }],
])('%s 單獨送出並鎖住該設定鍵', (key, value) => withQueue(async db => {
  const result = await createOperation(db, scope, 'setting.set', { key, value }, options)
  expect(result).toMatchObject({ kind: 'created', operation: { expect: { rev: 0 }, payload: { key, value } } })
  expect(projectors['setting.set'](result.operation)).toEqual([{ entity: 'setting', key: { key }, value: { value } }])
}))

test('發薪帶明示日期及跨切換選項，重疊的本機待送會攔下', () => withQueue(async db => {
  const payload = { job_ids: ['既有職務'], pay_date: '2026-11-15', include_legacy_periods: false }
  const result = await createOperation(db, scope, 'payroll.run', payload, options)
  expect(result).toMatchObject({ kind: 'created', operation: { payload } })
  expect(result.operation).not.toHaveProperty('expect')
  expect(await createOperation(db, scope, 'payroll.run', payload, options)).toMatchObject({ kind: 'payroll_pending' })
}))

test.each([
  ['job.save', { title: '班長', salary: 1.5, cycle: 'daily' }, 'salary'],
  ['job.set_assignees', { job_id: '班長', student_ids: ['同一人', '同一人'] }, 'student_ids'],
  ['setting.set', { key: 'dutyJobId', value: 3 }, 'value'],
  ['setting.set', { key: 'unknownSetting', value: '合成值' }, 'key'],
  ['setting.set', { key: 'taskTypes', value: [] }, 'value'],
  ['payroll.run', { job_ids: ['班長'], pay_date: '2026-02-30' }, 'pay_date'],
  ['payroll.run', { job_ids: ['班長'], pay_date: '2026-02-28', expect: { rev: 1 } }, 'expect'],
])('%s 擋下無效的 %j', (type, input, field) => withQueue(async db => {
  expect(await createOperation(db, scope, type, input, options)).toMatchObject({ kind: 'invalid_input', field })
}))
