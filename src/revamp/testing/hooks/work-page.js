import { appStore } from '../../app/app-store.js'
import { applyReadRowsInTransaction, listConfirmedRowsByEntity } from '../../data/confirmed-data.js'
import { formatDeviceDate, machineDate } from '../../map/today.js'
import { createSubmissionStatus } from '../../ops/index.js'
import { getClassStateInTransaction, runStorageTransaction, saveClassStateInTransaction } from '../../storage/queue-storage.js'
import { DEMO_SCOPE } from '../demo/demo-class.js'

// 測試入口：工作畫面用。造今天截止的作業與每位在學村民的繳交（可指定各種狀態的人數），
// 以及經 createSubmissionStatus 建一筆改繳交狀態的待送。
// 列照讀取同步寫列的同一條路（applyReadRowsInTransaction）寫進真的本機資料庫，形狀照樣本 read-state.json；
// 每次寫完發一次資料變更通知。「今天」和頁首一樣用這台裝置的日期。
export const name = 'workPage'

// 指定人數的順序：七種繳交狀態，接著 inactive（有繳交列但不參與）、none（沒有繳交列）；其餘在學村民是待收。
export const SEED_KINDS = Object.freeze(['on_time', 'late', 'makeup', 'pending', 'missing', 'leave', 'exempt', 'inactive', 'none'])

const today = () => machineDate(formatDeviceDate(new Date()))

function requireCounts(counts, available) {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) throw new TypeError('counts 要是物件')
  let total = 0
  for (const [kind, count] of Object.entries(counts)) {
    if (!SEED_KINDS.includes(kind)) throw new TypeError(`沒有這種狀態：${kind}`)
    if (!Number.isSafeInteger(count) || count < 0) throw new TypeError(`${kind} 的人數要是 0 以上的整數`)
    total += count
  }
  if (total > available) throw new RangeError(`指定了 ${total} 人，在學村民只有 ${available} 人`)
}

// 純函式：依指定人數造作業列與繳交列。students 是在學村民的列（依座號排好），newId 產生作業編號。
export function buildTaskRows({ date, students, tasks, newId }) {
  const rows = []
  for (const [index, { counts = {}, voided = false, dueOn = date, title = `測試作業${index + 1}` }] of tasks.entries()) {
    requireCounts(counts, students.length)
    const taskId = newId()
    rows.push({
      entity: 'task',
      key: { task_id: taskId },
      rev: 1,
      value: { title, task_type: '作業', page_text: null, published_on: date, due_on: dueOn, semester: '115-1', voided },
    })
    const kinds = SEED_KINDS.flatMap(kind => Array(counts[kind] ?? 0).fill(kind))
    for (const [seat, student] of students.entries()) {
      const kind = kinds[seat] ?? 'pending'
      if (kind === 'none') continue
      rows.push({
        entity: 'submission',
        key: { task_id: taskId, student_id: student.key.student_id },
        rev: 1,
        value: kind === 'inactive' ? { status: 'pending', assignment_active: false } : { status: kind, assignment_active: true },
      })
    }
  }
  return rows
}

const plain = row => ({ entity: row.entity, key: row.key, rev: row.rev, value: row.value })

// tasks：[{ counts: { on_time: 3, late: 1, … }, voided, dueOn, title }]，各項都可省略。
// 回傳寫進去的作業列與繳交列，以及在學村民的列（給瀏覽器測試拿去算預期的達成率）。
async function seedTodayTasks(tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) throw new TypeError('tasks 要是非空陣列')
  const db = await appStore.whenDatabaseReady()
  const students = (await listConfirmedRowsByEntity(db, DEMO_SCOPE, 'student'))
    .filter(row => row.value.enrollment_status === 'enrolled')
    .sort((left, right) => left.value.seat_number - right.value.seat_number)
  if (students.length === 0) throw new Error('沒有假資料班級，先呼叫 demoClass.enter()')
  const date = today()
  const rows = buildTaskRows({ date, students, tasks, newId: () => globalThis.crypto.randomUUID() })
  await runStorageTransaction(db, ['localLogin', 'confirmedRows', 'classState'], 'readwrite', async tx => {
    await applyReadRowsInTransaction(tx, DEMO_SCOPE, rows)
    // 指定 none 的治具對應已完整匯入、沒有 OP-10 的舊任務。
    if (tasks.some(task => task.counts?.none)) {
      const { seenSeq } = await getClassStateInTransaction(tx, DEMO_SCOPE)
      await saveClassStateInTransaction(tx, DEMO_SCOPE, { readSyncedSeq: seenSeq })
    }
  })
  appStore.notifyDataChanged()
  return {
    date,
    tasks: rows.filter(row => row.entity === 'task'),
    submissions: rows.filter(row => row.entity === 'submission'),
    students: students.map(plain),
  }
}

// 經操作入口建一筆「改繳交狀態」的待送（老師剛改、還沒送出）。回傳操作編號。
async function setSubmissionStatus({ taskId, studentId, status }) {
  const db = await appStore.whenDatabaseReady()
  const result = await createSubmissionStatus(db, DEMO_SCOPE, { task_id: taskId, student_id: studentId, status }, {
    randomUUID: () => globalThis.crypto.randomUUID(),
    now: () => Date.now(),
  })
  if (result.kind !== 'created') throw new Error(`建不出改繳交狀態的待送：${result.kind}`)
  appStore.notifyDataChanged()
  return result.operation.op_id
}

export function create() {
  return Object.freeze({ seedTodayTasks, setSubmissionStatus })
}
