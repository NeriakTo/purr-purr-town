import { downloadSpreadsheet } from '../export/spreadsheet.js'
import { STATUS } from '../passport/passport-model.js'
import { assignmentStatus, hasAssignedStatus, NOT_ASSIGNED } from '../read/task-assignments.js'
import { taskName } from '../today/today-model.js'
import { correctionLabel, correctionRows, rosterOf, submissionFor, submissionRows } from './task-overview-model.js'

const columns = [
  { title: '座號', width: 10 }, { title: '姓名', width: 19 },
  { title: '繳交狀態', width: 19 }, { title: '訂正', width: 27 },
]
const colors = {
  pending: 'FFFCF1CD', on_time: 'FFDEF2DE', late: 'FFFFE7C4',
  missing: 'FFF8D6D5', leave: 'FFEAE2F7', exempt: 'FFE7E9ED', makeup: 'FFD8EEEE',
}

export function taskWorkbook(confirmed, taskId, classroom) {
  const task = confirmed.find(row => row.entity === 'task' && row.key.task_id === taskId && !row.incomplete)
  if (!task) return null
  const title = taskName(task.value)
  const date = task.value.due_on
  const latest = new Map()
  for (const round of correctionRows(confirmed)) {
    if (round.taskId !== taskId || (latest.get(round.studentId)?.round ?? 0) >= round.round) continue
    latest.set(round.studentId, round)
  }
  const submissions = submissionRows(confirmed)
  const roster = rosterOf(confirmed).filter(person => !person.incomplete)
  const styles = roster.map(person => {
    const submission = submissionFor(submissions, taskId, person.id)
    return submission?.incomplete ? null : assignmentStatus(task, person.id, submission?.value)
  })
  const rows = roster.map((person, index) => {
    const round = latest.get(person.id)
    const status = styles[index]
    return [
      person.seat, person.name, status === NOT_ASSIGNED ? '沒有這份作業' : (STATUS[status] ?? ''),
      round && hasAssignedStatus(status) ? '第 ' + round.round + ' 輪 ' + correctionLabel(round.status) : '',
    ]
  })
  return {
    filename: [classroom, title, date].filter(Boolean).join('-') + '.xlsx',
    title: [classroom, title, date].filter(Boolean).join(' · '),
    sheetName: '任務狀態', columns, rows, rowStyle: index => ({ fillColor: colors[styles[index]] }),
  }
}

export async function downloadTaskWorkbook(confirmed, taskId, classroom, downloadHost) {
  const workbook = taskWorkbook(confirmed, taskId, classroom)
  if (workbook && downloadHost) await downloadSpreadsheet({ ...workbook, downloadHost })
}
