import { STATUS } from './passport-model.js'

const taskCards = {
  basis_changed: 'status-changed',
  effect_already_active: 'effect-active',
}

export function taskUndoConflicts(data, studentId, model) {
  const tasks = [...model.current, ...model.history]
  return data.attention.flatMap(record => {
    if (record.code !== 'UNDO_CONFLICT' || record.operation?.type !== 'op.undo' ||
      record.receipt?.op_id !== record.op_id || record.receipt.status !== 'rejected') return []
    const target = data.operations.find(op => op.op_id === record.operation.payload.target_op_id)
    if (target?.type !== 'submission.set_status' || target.payload.student_id !== studentId) return []
    const current = record.receipt.current
    const card = taskCards[current?.reason]
    const task = tasks.find(task => task.id === target.payload.task_id)
    const now = STATUS[current?.value?.status] ?? STATUS[task?.status]
    if (!card || !task || !now) return []
    return [{ id: record.op_id, card, taskId: task.id, subject: task.title, now }]
  })
}
