import { applyReadRowsInTransaction, listConfirmedRowsByEntityInTransaction } from '../../data/confirmed-data.js'
import { formatDeviceDate, machineDate } from '../../map/today.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listOperationsInTransaction, runStorageTransaction,
  saveClassStateInTransaction,
} from '../../storage/queue-storage.js'
import { buildDemoLogin, DEMO_SCOPE, studentIdOf } from './demo-class.js'

const scope = DEMO_SCOPE
const stores = ['localLogin', 'confirmedRows', 'queuedOps', 'classState']
const statuses = ['pending', 'on_time', 'late', 'missing', 'leave', 'exempt', 'makeup']

function day(now, offset = 0) {
  const date = new Date(now)
  date.setDate(date.getDate() + offset)
  return machineDate(formatDeviceDate(date))
}

function demoTaskRows(now) {
  const tasks = [
    ['task-overview-demo-work', '測試作業01', '作業', 0, false],
    ['task-overview-demo-exam', '測試考試01', '考試', 2, false],
    ['task-overview-demo-form', '測試回條01', '回條', 3, false],
    ['task-overview-demo-void', '測試作業02', '作業', -2, true],
    ['task-overview-demo-old-void', '測試作業03', '作業', -4, true],
  ]
  const rows = tasks.map(([task_id, title, task_type, offset, voided]) => ({
    entity: 'task', key: { task_id }, rev: 1,
    value: { title, task_type, due_on: day(now, offset), published_on: day(now, Math.min(offset - 1, 0)),
      voided, page_text: null },
  }))
  for (const [task_id] of tasks) {
    for (let seat = 1; seat <= 25; seat++) {
      const complete = task_id === 'task-overview-demo-form'
      const status = complete ? 'on_time' : statuses[(seat - 1) % statuses.length]
      rows.push({ entity: 'submission', key: { task_id, student_id: studentIdOf(seat) }, rev: 1,
        value: { status, assignment_active: seat !== 17 } })
    }
  }
  const rounds = [
    [1, 'confirmed', 1], [1, 'required', 2], [2, 'returned', 1], [3, 'cancelled', 1], [4, 'required', 1],
  ]
  rounds.forEach(([seat, status, round], index) => rows.push({
    entity: 'correction', key: { correction_id: 'task-overview-demo-round-' + (index + 1) }, rev: 1,
    value: { task_id: rows[0].key.task_id, student_id: studentIdOf(seat), status, round,
      due_on: day(now, seat === 4 ? -1 : 1), note: null },
  }))
  return rows
}

export function seedDemoTaskOverview(db, now) {
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== scope.accountId || login.token !== buildDemoLogin(now).token) return
    const [state, tasks, queue] = await Promise.all([
      getClassStateInTransaction(tx, scope), listConfirmedRowsByEntityInTransaction(tx, scope, 'task'),
      listOperationsInTransaction(tx, scope),
    ])
    if (state.taskOverviewDemoSeeded || tasks.length || queue.some(op => op.type.startsWith('task.'))) return
    await applyReadRowsInTransaction(tx, scope, demoTaskRows(now))
    await saveClassStateInTransaction(tx, scope, { taskOverviewDemoSeeded: true, readSyncedSeq: state.seenSeq })
  })
}
