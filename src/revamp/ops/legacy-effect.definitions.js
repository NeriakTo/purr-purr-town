import { noTargets } from './registry.js'
import { InvalidOperationInput, requireId } from './validation.js'

const linkable = new Set(['late', 'missing', 'makeup'])
const events = new Set(['submission.late', 'submission.missing'])

function prepare({ task_id, student_id, effect_id, resolution, transaction_id, event, status }) {
  requireId(task_id, 'task_id')
  requireId(student_id, 'student_id')
  requireId(effect_id, 'effect_id')
  const payload = { effect_id, resolution }
  if (resolution === 'link') {
    requireId(transaction_id, 'transaction_id')
    if (!linkable.has(status)) throw new InvalidOperationInput('status', '目前狀態不能連結舊扣分')
    payload.transaction_id = transaction_id
    if (status === 'makeup' && events.has(event)) payload.event = event
    else if (status === 'makeup' || event !== undefined) throw new InvalidOperationInput('event', '舊扣分種類不符')
  } else if (resolution !== 'none' || transaction_id !== undefined || event !== undefined) {
    throw new InvalidOperationInput('resolution', '舊扣分回答不符')
  }
  const target = { entity: 'submission', key: { task_id, student_id } }
  return { payload, expect: 'auto', targets: [target], expectTarget: target }
}

export const definitions = [{
  type: 'legacy_effect.resolve',
  prepare,
  project: () => null,
  describeTargets: noTargets,
  requiresConnection: false,
}]
