import { listOperationsInTransaction } from '../storage/queue-storage.js'
import { noTargets } from './registry.js'
import { InvalidOperationInput, requireCalendarDay, requireId } from './validation.js'

function prepare(input) {
  const { job_ids, pay_date, include_legacy_periods = false } = input
  if (Object.hasOwn(input, 'expect')) throw new InvalidOperationInput('expect', '發薪不帶版本')
  if (!Array.isArray(job_ids) || !job_ids.length || new Set(job_ids).size !== job_ids.length) {
    throw new InvalidOperationInput('job_ids', '須選擇不重複的職務')
  }
  for (const id of job_ids) requireId(id, 'job_ids')
  requireCalendarDay(pay_date, 'pay_date')
  if (typeof include_legacy_periods !== 'boolean') {
    throw new InvalidOperationInput('include_legacy_periods', '須為布林值')
  }
  return { payload: { job_ids, pay_date, include_legacy_periods } }
}

export const definitions = [{
  type: 'payroll.run',
  prepare,
  describeTargets: noTargets,
  project: () => null,
  async checkInTransaction(tx, scope, { job_ids }, prior = []) {
    const operations = [...await listOperationsInTransaction(tx, scope), ...prior]
    if (operations.some(op => op.type === 'payroll.run' && op.payload.job_ids.some(id => job_ids.includes(id)))) {
      return { kind: 'payroll_pending' }
    }
  },
}]
