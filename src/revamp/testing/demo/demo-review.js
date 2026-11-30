import { applyReadRowsInTransaction } from '../../data/confirmed-data.js'
import { formatDeviceDate, machineDate } from '../../map/today.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, requestResult, runStorageTransaction,
  saveClassStateInTransaction, saveLocalLoginInTransaction, serializeEntityKey,
} from '../../storage/queue-storage.js'
import { buildTaskRows } from '../hooks/work-page.js'
import { buildDemoLogin, DEMO_REVIEW_SCOPE, DEMO_ROWS, DEMO_SCOPE, seedDemoPin, studentIdOf } from './demo-class.js'

const id = suffix => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`
export const reviewDeviceDay = now => machineDate(formatDeviceDate(new Date(now)))
const scope = DEMO_REVIEW_SCOPE
const stores = ['localLogin', 'classState', 'confirmedRows', 'readOperations', 'readTransactions', 'derivedState', 'accountSettings']
const students = DEMO_ROWS.filter(row => row.entity === 'student')
const accounts = DEMO_ROWS.filter(row => row.entity === 'account')
const adjustments = accounts.flatMap(({ key: { student_id }, value: { balance } }) => {
  const amounts = student_id === studentIdOf(1) ? [1270, 30, -20] : [balance].filter(Boolean)
  return amounts.map(amount => ({
    student_id, amount, reason: '手動調整',
  }))
})
const baseRows = DEMO_ROWS.map(row => {
  if (row.entity === 'class') return { ...row, key: { class_id: scope.classId } }
  if (row.entity !== 'account') return row
  const count = adjustments.filter(item => item.student_id === row.key.student_id).length
  return { ...row, rev: row.rev + count }
})

async function writeLedger(tx, now) {
  for (const [index, payload] of adjustments.entries()) {
    const op_id = id(`c0020${index.toString(16)}`)
    const class_seq = index + 2
    const time = new Date(now - (adjustments.length - index) * 1000).toISOString()
    const operation = {
      ...scope, type: 'points.adjust', op_id, class_seq, payload, actor_kind: 'teacher',
      batch_id: null, client_time: time, committed_at: time,
    }
    const transaction = {
      ...scope, ...payload, op_id, class_seq, transaction_id: id(`c0021${index.toString(16)}`),
      kind: 'adjust', origin: 'op', earned_delta: payload.amount, occurred_at: time, effective_at: time,
      semester: '115-1', voided: false, chain_broken: false, batch_id: null, rule_id: null, rule_rev: null,
      legacy_id: null, source_path: null, legacy_semantics: null, transaction_type: null,
      root_transaction_id: null, corrected_transaction_id: null, restored_from_transaction_id: null,
    }
    await requestResult(tx.objectStore('readOperations').put(operation))
    await requestResult(tx.objectStore('readTransactions').put(transaction))
  }
}

// 登入防護和播種共用一筆交易。多分頁依同一個任務鍵判斷當日是否已就緒。
export function seedDemoReview(db, { now, refresh = false }) {
  const date = reviewDeviceDay(now)
  const taskId = id(`c002${date.replaceAll('-', '')}`)
  const demoLogin = { ...buildDemoLogin(now), accountId: scope.accountId }
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    const reviewing = login?.accountId === scope.accountId && login.token === demoLogin.token
    const legacyDemo = login?.accountId === DEMO_SCOPE.accountId && login.token === demoLogin.token
    if (refresh ? !reviewing : login && !reviewing && !legacyDemo) return false
    await seedDemoPin(tx, scope.accountId)
    if (!refresh && (!reviewing || login.requiresLogin || Date.parse(login.expiresAt) <= now)) {
      await saveLocalLoginInTransaction(tx, demoLogin)
    }

    const taskKey = [scope.accountId, scope.classId, 'task', serializeEntityKey({ task_id: taskId })]
    if (await requestResult(tx.objectStore('confirmedRows').get(taskKey))) return true
    const state = await getClassStateInTransaction(tx, scope)
    const firstRead = !state.readSyncedSeq
    // 共用樣本產生器把準時放在最前面，先傳入座號 02～06。
    const taskRows = buildTaskRows({
      date, students: [...students.slice(1, 6), students[0], ...students.slice(6)],
      tasks: [{ counts: { on_time: 5 } }], newId: () => taskId,
    })
    const class_seq = Math.max(state.seenSeq, state.appliedSeq, state.readSyncedSeq ?? 0, adjustments.length + 1) + 1
    if (firstRead) {
      await applyReadRowsInTransaction(tx, scope, baseRows)
      await writeLedger(tx, now)
      await requestResult(tx.objectStore('derivedState').put({
        ...scope, class_seq, legacy_effects: [], payroll: [], agent_batches: [],
      }))
    }
    await applyReadRowsInTransaction(tx, scope, taskRows)
    await saveClassStateInTransaction(tx, scope, {
      notCreated: false, seenSeq: class_seq, appliedSeq: class_seq, readSyncedSeq: class_seq,
    })
    return true
  })
}
