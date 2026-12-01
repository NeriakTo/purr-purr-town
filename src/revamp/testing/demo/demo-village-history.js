import { applyReadRowsInTransaction, listConfirmedRowsByEntityInTransaction } from '../../data/confirmed-data.js'
import { formatDeviceDate, machineDate } from '../../map/today.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listOperationsInTransaction, requestResult,
  runStorageTransaction, saveClassStateInTransaction,
} from '../../storage/queue-storage.js'
import { buildDemoLogin, DEMO_SCOPE, studentIdOf } from './demo-class.js'

const scope = DEMO_SCOPE
const taskId = 'history-demo-work'
const stores = ['localLogin', 'confirmedRows', 'queuedOps', 'classState', 'derivedState']

function day(now, offset) {
  const date = new Date(now)
  date.setDate(date.getDate() + offset)
  return machineDate(formatDeviceDate(date))
}

function demoRows(now) {
  const tasks = [
    [taskId, '測試作業01', '作業', -2],
    ['history-demo-quiz', '測試考試01', '考試', -4],
    ['history-demo-round', '測試訂正01', '訂正', -6],
    ['history-demo-today', '測試回條01', '回條', 0],
  ]
  const statuses = ['missing', 'late', 'on_time', 'makeup', 'leave', 'exempt', 'pending']
  const rows = []
  for (const [task_id, title, task_type, offset] of tasks) {
    rows.push({ entity: 'task', key: { task_id }, rev: 1, value: {
      title, task_type, due_on: day(now, offset), published_on: day(now, offset - 2), voided: false, page_text: null,
    } })
    for (let seat = 1; seat <= 25; seat++) {
      rows.push({ entity: 'submission', key: { task_id, student_id: studentIdOf(seat) }, rev: 1, value: {
        status: task_type === '考試' ? 'on_time' : statuses[(seat - 1) % statuses.length],
        assignment_active: true,
      } })
    }
  }
  return rows
}

function demoEffect(now) {
  const candidates = [
    ['history-demo-deduction', '作業缺交', -7, true, false],
    ['history-demo-late', '作業遲交', -4, true, false],
    ['history-demo-other', '測試扣分01', -8, false, true],
  ].map(([transaction_id, reason, effective_amount, default_listed, suggested]) => ({
    transaction_id, reason, effective_amount, default_listed, suggested, effective_at: day(now, -2) + 'T04:00:00Z',
  }))
  return {
    effect_id: 'history-demo-effect', task_id: taskId, student_id: studentIdOf(1), status: 'legacy_unresolved', candidates,
  }
}

export function seedDemoVillageHistory(db, now) {
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== scope.accountId || login.token !== buildDemoLogin(now).token) return
    const [state, tasks, queue] = await Promise.all([
      getClassStateInTransaction(tx, scope), listConfirmedRowsByEntityInTransaction(tx, scope, 'task'),
      listOperationsInTransaction(tx, scope),
    ])
    if (state.historyDemoSeeded || tasks.length || queue.some(op => op.type.startsWith('task.'))) return
    const store = tx.objectStore('derivedState')
    const previous = await requestResult(store.get([scope.accountId, scope.classId]))
    await applyReadRowsInTransaction(tx, scope, demoRows(now))
    await requestResult(store.put({
      payroll: [], agent_batches: [], ...previous, ...scope, class_seq: state.seenSeq,
      legacy_effects: [...(previous?.legacy_effects ?? []), demoEffect(now)],
    }))
    await saveClassStateInTransaction(tx, scope, { historyDemoSeeded: true, readSyncedSeq: state.seenSeq })
  })
}
