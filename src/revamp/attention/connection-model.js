import { STATUSES } from '../checkin/checkin-model.js'
import { confirmationSource } from '../confirmation/confirmation-model.js'
import { formatMonthDay } from '../status/sync-rules.js'
import { taskName } from '../today/today-model.js'
import { deliveryIssue } from './delivery-issues.js'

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
  const target = (operation.type === 'confirmation.confirm' || operation.type === 'confirmation.reject') &&
    rowOf(connection, 'confirmation', 'confirmation_id', operation.payload.confirmation_id)?.value
  const studentId = base.studentId ?? target?.student_id
  const taskId = base.taskId ?? target?.task_id
  const student = studentId && rowOf(connection, 'student', 'student_id', studentId)
  const task = taskId && rowOf(connection, 'task', 'task_id', taskId)
  const description = student ? [student.value.seat_number, student.value.name].filter(value => value != null).join(' ')
    : studentId ? '學生資料已無法顯示' : '全班'
  const pending = connection.operations.includes(operation)
  const pendingPublish = pending && base.taskId && !task && operation.type === 'submission.set_status'
    ? connection.operations.find(item => item.type === 'task.create' && item.payload?.task_id === base.taskId) : null
  const title = taskName(task?.value ?? pendingPublish?.payload)
  const publishTitle = pending && operation.type === 'task.create' && taskName(operation.payload)
  const due = task?.value.due_on
  const dueText = /^\d{4}-\d{2}-\d{2}$/.test(due)
    ? formatMonthDay(new Date(due + 'T00:00:00').valueOf()) : null
  const proposal = operation.type === 'submission.propose'
  const mark = operation.type === 'submission.set_status' && pending
    ? statusText(operation.payload?.status) : null
  return {
    ...base, student, task, subject: description, created: timeText(operation.createdAt),
    action: proposal && title ? `學生點收：${title}${dueText ? `（截止 ${dueText}）` : ''}`
      : title && mark ? `${title} 記${mark}`
      : publishTitle || [title, base.operation].filter(Boolean).join(' · '),
  }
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

export function proposalReason(record, line) {
  const current = statusText(record.current?.value?.status)
  if (record.code === 'STALE_STATE' && current) return { key: 'recorded', title: '老師已經記過了', reason: '已經記過了，現在是' + current }
  if (line.task?.value.voided || record.current?.value?.voided === true) return { key: 'voided', title: '這份作業剛被作廢' }
  return { key: record.reason, title: line.reason }
}

export function attentionSections(connection) {
  const sections = new Map()
  const standalone = []
  for (const group of connection.groups) {
    const { latest, members, actions } = group
    const line = lineOf(connection, latest.operation, latest.code)
    const isProposal = latest.operation.type === 'submission.propose'
    const proposal = isProposal ? proposalReason(latest, line) : null
    const source = confirmationSource(latest, connection.entities, members)
    const item = { group, line, proposal, source }
    if (source || actions.includes('retry_cancellation') || actions.includes('reapply') || latest.code === 'UNDO_CONFLICT') {
      standalone.push(item)
      continue
    }
    const reason = proposal ? `student:${proposal.key}` : latest.reason
    if (!sections.has(reason)) sections.set(reason, { title: proposal?.title ?? line.reason, items: [] })
    const section = sections.get(reason)
    // 同組多筆證據可能有不同拒收原因，仍可逐則結案。
    const batchable = isProposal
      ? members.every(record => proposalReason(record, line).key === proposal.key)
      : members.every(record => record.reason === reason)
    section.items.push({ ...item, batchable })
  }
  return { standalone, sections: [...sections.values()] }
}
