import { STATUSES } from '../checkin/checkin-model.js'
import { taskName } from '../today/today-model.js'
import { deliveryIssue, isSeatingOverlapRejection } from './delivery-issues.js'
import { correctionRoundActions } from '../ops/correction.definitions.js'
import { occupiesSeat } from '../ops/roster.definitions.js'

const dateFormat = new Intl.DateTimeFormat('zh-TW', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const LOGIN_CODES = new Set(['AUTH_REQUIRED', 'AUTH_EXPIRED'])
export const statusText = value => STATUSES[value]?.[0]
export const timeText = value => Number.isFinite(new Date(value).valueOf()) && value != null ? dateFormat.format(new Date(value)) : null

export function rowOf(connection, entity, key, id) {
  return connection.entities[entity]?.find(row => !row.incomplete && row.key[key] === id)
}

export function lineOf(connection, operation, code) {
  const base = deliveryIssue(operation, code)
  const target = Object.hasOwn(correctionRoundActions, operation.type)
    ? rowOf(connection, 'correction', 'correction_id', operation.payload.correction_id)?.value
    : (operation.type === 'confirmation.confirm' || operation.type === 'confirmation.reject') &&
      rowOf(connection, 'confirmation', 'confirmation_id', operation.payload.confirmation_id)?.value
  const studentId = base.studentId ?? target?.student_id
  const taskId = base.taskId ?? target?.task_id
  const student = studentId && rowOf(connection, 'student', 'student_id', studentId)
  const task = taskId && rowOf(connection, 'task', 'task_id', taskId)
  const assignees = operation.type === 'task.create' && operation.payload?.assignee_ids
  const added = operation.type === 'student.add' ? operation.payload : null
  const description = added ? [added.seat_number, added.name].filter(value => value != null).join(' ')
    : student ? [student.value.seat_number, student.value.name].filter(value => value != null).join(' ')
    : studentId ? '學生資料已無法顯示' : '全班'
  const subject = Array.isArray(assignees) && !operation.publishForClass ? `選了 ${assignees.length} 人` : description
  const pending = connection.operations.includes(operation)
  const pendingPublish = pending && base.taskId && !task && operation.type === 'submission.set_status'
    ? connection.operations.find(item => item.type === 'task.create' && item.payload?.task_id === base.taskId) : null
  const title = taskName(task?.value ?? pendingPublish?.payload)
  const publishTitle = operation.type === 'task.create' && taskName(operation.payload)
  const mark = operation.type === 'submission.set_status' && pending
    ? statusText(operation.payload?.status) : null
  return {
    ...base, student, task, subject, created: timeText(operation.createdAt),
    action: added ? '新增村民' : title && mark ? `${title} 記${mark}`
      : publishTitle || [title, base.operation].filter(Boolean).join(' · '),
  }
}

function addVillagerRejection(connection, record) {
  if (record.operation.type !== 'student.add' || record.code !== 'INVALID_PAYLOAD' ||
      record.level !== 'receipt' || record.operation.cancelSource ||
      (connection.rosterReadSeq ?? 0) < (record.rosterRequiredSeq ?? 0)) return null
  const { student_id, seat_number, name } = record.operation.payload
  if (!Number.isInteger(seat_number) || typeof name !== 'string') return null
  const occupant = connection.entities.student?.some(row => !row.incomplete &&
    row.key.student_id !== student_id && occupiesSeat(row.value, seat_number))
  return occupant ? `座號 ${seat_number} 已有村民使用，${name} 沒有新增。` : null
}

export function pendingStatus(operation, summary) {
  const { connection, checkedAt } = summary
  const cancelling = operation.status === 'cancelling'
  const code = cancelling ? operation.cancelCode : operation.lastCode
  const sender = connection.senderClass?.opId === operation.op_id ? connection.senderClass : null
  if (code === 'CLASS_FORBIDDEN') return {
    text: deliveryIssue(operation, code).reason,
    detail: cancelling ? '這個班不屬於目前帳號：放棄時伺服器這樣回覆，內容保留' : null,
    forbidden: true,
    retryCancellation: cancelling,
  }
  if (operation.status === 'paused') return { text: '同步暫停：伺服器連續出錯', retryPaused: true, diagnostic: true }
  if (cancelling && !LOGIN_CODES.has(code) && !summary.login && code !== 'RELAY_FORBIDDEN') {
    return { text: '放棄中，等伺服器回覆。離線時連線後才會完成', diagnostic: Boolean(code) }
  }
  if (summary.login || sender?.status === 'waiting_login') {
    return { text: '等重新登入：登入已到期', relogin: true, diagnostic: Boolean(code) }
  }
  if ((code === 'RELAY_FORBIDDEN' || sender?.status === 'waiting_relay_pass') && !connection.hasRelayPass) {
    return { text: '等重新登入：這台裝置還沒輸入轉送通行碼', relayPass: true }
  }
  if (cancelling) return { text: '放棄中，等伺服器回覆。離線時連線後才會完成', diagnostic: Boolean(code) }
  if (operation.status === 'sending') return { text: '送出中' }
  if (operation.type === 'shop.purchase' || operation.type === 'inventory.use') {
    if (operation.attempts > 0 || code === 'RESPONSE_LOST') return { text: '結果確認中', diagnostic: Boolean(code), lookup: true }
  }
  if (code === 'RELAY_FORBIDDEN' || code === 'ORIGIN_FORBIDDEN') {
    return { text: deliveryIssue(operation, code).reason, diagnostic: true }
  }
  if (operation.nextAttemptAt > checkedAt) {
    return { text: '還沒送成，稍後自動再試', diagnostic: Boolean(code) }
  }
  return { text: '待送' }
}

export function actorTime(current) {
  const name = typeof current?.actor?.name === 'string' ? current.actor.name : null
  return [name, timeText(current?.committed_at)].filter(Boolean).join(' ')
}

export function attentionSections(connection) {
  const sections = new Map()
  const standalone = []
  for (const original of connection.groups) {
    const { latest, members } = original
    const actions = Object.hasOwn(correctionRoundActions, latest.operation.type)
      ? original.actions.filter(action => action !== 'reapply') : original.actions
    const group = { ...original, actions }
    const line = lineOf(connection, latest.operation, latest.code)
    const seatRejection = addVillagerRejection(connection, latest)
    const programmerError = latest.programmerError === true && !seatRejection &&
      !isSeatingOverlapRejection(latest.operation, latest.code)
    const item = { group, line, seatRejection, programmerError }
    if (actions.includes('retry_cancellation') || actions.includes('reapply') || latest.code === 'UNDO_CONFLICT') {
      standalone.push(item)
      continue
    }
    const reason = latest.reason
    if (!sections.has(reason)) sections.set(reason, { title: line.reason, items: [] })
    const section = sections.get(reason)
    // 同組多筆證據可能有不同拒收原因，仍可逐則結案。
    const batchable = members.every(record => record.reason === reason)
    section.items.push({ ...item, batchable })
  }
  return { standalone, sections: [...sections.values()] }
}
