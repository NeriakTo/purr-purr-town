import { SEVEN_DAYS_MS } from '../status/sync-rules.js'

export const EMPTY_BELL_TEXT = '目前沒有要處理的事'
export const BELL_TITLE = '通知'

function checkinRow(event) {
  const { id, kind, studentId, name } = event
  const detail = kind === 'changed' ? '被別處改成請假，標記已取消' : '原本有學生的提議，已由你取代'
  return { id, kind, studentId, text: `${name} ${detail}`, action: '看這張卡' }
}

function countRow(kind, count, text, action, extra) {
  return { id: kind, kind, count, text, action, ...extra }
}

export function buildBellModel(scope, {
  checkin = [], issues = 0, student = 0, deferred = 0, login = false, offline = false, operations = [], now,
} = {}) {
  const checkinRows = ['changed', 'replaced'].flatMap(kind =>
    checkin.filter(event => event.kind === kind).map(checkinRow))
  const visibleCheckins = checkinRows.length > 5
    ? [...checkinRows.slice(0, 4), { id: 'overflow', kind: 'overflow', text: `還有 ${checkinRows.length - 4} 人` }]
    : checkinRows

  const ownOperations = operations.filter(row => row.accountId === scope.accountId && row.classId === scope.classId)
  const paused = ownOperations.filter(row => row.status === 'paused').length
  const aged = ownOperations.filter(row => now - row.createdAt > SEVEN_DAYS_MS).length
  const remaining = []
  if (issues) remaining.push(countRow('attention', issues, `有 ${issues} 則沒有送成，要你決定`, '去處理'))
  if (student) remaining.push(countRow('student', student, `學生點收 ${student} 則等你確認`, '去確認'))
  if (deferred) remaining.push(countRow('deferred', deferred, `小野有 ${deferred} 批等你確認`, '去確認'))
  if (login) remaining.push(countRow('login', 1, '登入到期，待送的先留在這台裝置', '重新登入', {
    disabled: offline, hint: offline ? '連線後可以重新登入' : undefined,
  }))
  if (paused) remaining.push(countRow('pause', 1, `同步暫停，卡在 ${paused} 筆`, '去處理'))
  if (aged) remaining.push(countRow('aged', 1, `有 ${aged} 筆放了超過 7 天還沒送出`, '去處理'))

  const total = checkinRows.length + remaining.reduce((sum, row) => sum + row.count, 0)
  return {
    total,
    badge: total === 0 ? null : total > 99 ? '99+' : String(total),
    rows: [...visibleCheckins, ...remaining],
    eventRows: [...checkinRows, ...remaining],
  }
}
