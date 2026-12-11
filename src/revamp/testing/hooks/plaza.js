import { appStore } from '../../app/app-store.js'
import { applyReadRowsInTransaction, listConfirmedRowsByEntity } from '../../data/confirmed-data.js'
import { createSubmissionProposal } from '../../ops/index.js'
import { runStorageTransaction } from '../../storage/queue-storage.js'
import { DEMO_SCOPE } from '../demo/demo-class.js'

// 測試入口：村民廣場用。改村民的在學狀態、小隊、姓名，改組長、改餘額，寫一列貨幣設定，
// 寫學生點收提議的確認列，以及經 createSubmissionProposal 建一筆本機提議（待送）。
// 列照讀取同步寫列的同一條路（applyReadRowsInTransaction）寫進真的本機資料庫，形狀照樣本 read-state.json；
// 改既有的列時版本加 1。每次寫完發一次資料變更通知。今天與過去截止的作業用 workPage.seedTodayTasks（有 dueOn）。
export const name = 'plaza'

const STUDENT_FIELDS = new Set(['enrollment_status', 'group_key', 'name', 'exempt_subjects', 'seat_number'])

// 純函式：既有的列改幾個欄位，版本加 1（讀取同步只收版本比較新的列）。
export function updatedRow(row, changes) {
  return { entity: row.entity, key: row.key, rev: row.rev + 1, value: { ...row.value, ...changes } }
}

// 純函式：貨幣設定列（setting 的 key 是 currency，值包在 value.value 裡）。
export function currencyRow(currency, rev = 1) {
  return { entity: 'setting', key: { key: 'currency' }, rev, value: { value: currency } }
}

// 純函式：一列確認列。學生點收提議是 leader_proposal；小野暫緩是 agent_held（沒有作業與村民）。
export function confirmationRow({ confirmationId, taskId = null, studentId = null, proposedStatus = 'on_time', kind = 'leader_proposal', status = 'pending', createdAt }) {
  const held = kind === 'agent_held'
  return {
    entity: 'confirmation',
    key: { confirmation_id: confirmationId },
    rev: 1,
    value: {
      kind,
      status,
      task_id: held ? null : taskId,
      batch_id: held ? confirmationId : null,
      created_at: createdAt,
      student_id: held ? null : studentId,
      held_reason: held ? 'max_students_per_call' : null,
      processed_at: null,
      created_op_id: confirmationId,
      processed_op_id: null,
      proposed_status: held ? null : proposedStatus,
    },
  }
}

async function database() {
  return appStore.whenDatabaseReady()
}

async function rowsOf(entity) {
  return listConfirmedRowsByEntity(await database(), DEMO_SCOPE, entity)
}

async function studentBySeat(seat) {
  const student = (await rowsOf('student')).find(row => row.value.seat_number === seat)
  if (!student) throw new Error(`沒有座號 ${seat} 的村民，先呼叫 demoClass.enter()`)
  return student
}

async function write(rows) {
  await runStorageTransaction(await database(), ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, DEMO_SCOPE, rows))
  appStore.notifyDataChanged()
}

// changes 只能有 enrollment_status、group_key、name。回傳村民編號。
async function updateStudent(seat, changes) {
  if (!changes || typeof changes !== 'object') throw new TypeError('changes 要是物件')
  for (const field of Object.keys(changes)) {
    if (!STUDENT_FIELDS.has(field)) throw new TypeError(`不能改這個欄位：${field}`)
  }
  const student = await studentBySeat(seat)
  await write([updatedRow(student, changes)])
  return student.key.student_id
}

// 把某一隊的組長換成某個座號的村民；seat 給 null 就是沒有組長。
async function setLeader(groupKey, seat) {
  const group = (await rowsOf('group')).find(row => row.key.group_key === groupKey)
  if (!group) throw new Error(`沒有小隊 ${groupKey}`)
  const leaderId = seat === null ? null : (await studentBySeat(seat)).key.student_id
  await write([updatedRow(group, { leader_student_id: leaderId })])
}

async function setBalance(seat, balance) {
  if (!Number.isSafeInteger(balance)) throw new TypeError('餘額要是整數')
  const student = await studentBySeat(seat)
  const account = (await rowsOf('account')).find(row => row.key.student_id === student.key.student_id)
  if (!account) throw new Error(`座號 ${seat} 沒有帳戶列`)
  await write([updatedRow(account, { balance })])
}

async function setCurrency(currency) {
  const current = (await rowsOf('setting')).find(row => row.key.key === 'currency')
  await write([current ? updatedRow(current, { value: currency }) : currencyRow(currency)])
}

// 寫一列確認列（後端讀回來的學生點收提議或小野暫緩）。回傳確認編號。
async function addConfirmation({ seat = null, taskId = null, proposedStatus = 'on_time', kind = 'leader_proposal', status = 'pending' } = {}) {
  const studentId = seat === null ? null : (await studentBySeat(seat)).key.student_id
  const confirmationId = globalThis.crypto.randomUUID()
  await write([confirmationRow({ confirmationId, taskId, studentId, proposedStatus, kind, status, createdAt: new Date().toISOString() })])
  return confirmationId
}

// 經操作入口建一筆學生點收提議（這台裝置上的待送）。回傳操作編號。
async function proposeSubmission({ seat, taskId, proposedStatus = 'on_time' }) {
  const student = await studentBySeat(seat)
  const result = await createSubmissionProposal(await database(), DEMO_SCOPE, {
    task_id: taskId, student_id: student.key.student_id, proposed_status: proposedStatus,
  }, { randomUUID: () => globalThis.crypto.randomUUID(), now: () => Date.now() })
  if (result.kind !== 'created') throw new Error(`建不出學生點收提議：${result.kind}`)
  appStore.notifyDataChanged()
  return result.operation.op_id
}

export function create() {
  return Object.freeze({ updateStudent, setLeader, setBalance, setCurrency, addConfirmation, proposeSubmission })
}
