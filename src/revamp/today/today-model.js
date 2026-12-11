import { defaultTaskAssigneeIds } from '../ops/task.definitions.js'
import { assignmentStatus, hasAssignedStatus } from '../read/task-assignments.js'

// 今日任務要顯示的每一個值（純函式，不讀資料庫、不碰畫面）。
// 輸入整班的列（預估結果的列，形狀照讀取格式的版本列；pendingOperations 是還沒送到的變更）與日期 YYYY-MM-DD。
// 所看的日期決定任務卡；裝置日期決定發布表單的預設截止日。畫面元件只讀這裡的結果。

// 完成與不進分母的狀態：和村民卡的完成數、頁首的達成率同一組。
const DONE = new Set(['on_time', 'late', 'makeup'])
const EXCUSED = new Set(['leave', 'exempt'])
const DATE = /^\d{4}-\d{2}-\d{2}$/

// 沒有任務類型設定時的選項：同新班預設（server/db-v2/sql/377-class-create-defaults.sql 的 taskTypes）。
export const DEFAULT_TASK_TYPES = Object.freeze(['作業', '訂正', '攜帶物品', '考試', '通知單', '回條'])
export const DEFAULT_SUBJECTS = Object.freeze(['國語', '數學', '英語', '社會', '自然'])

const collator = new Intl.Collator('zh-Hant-TW')
const pairKey = (taskId, studentId) => JSON.stringify([taskId, studentId])

function requireDate(date) {
  if (typeof date !== 'string' || !DATE.test(date)) throw new TypeError('date 要是 YYYY-MM-DD')
}

// 隔天：用日曆日相加，不經這台裝置的時區。
export function nextDay(date) {
  requireDate(date)
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

// 作業名：標題；有頁碼時接一個半形空白再接頁碼。
export function taskName(value) {
  const title = typeof value?.title === 'string' ? value.title : ''
  const page = value?.page_text
  return typeof page === 'string' && page !== '' ? `${title} ${page}` : title
}

// 任務類型的選項：setting 列 key 是 taskTypes 的值（字串陣列）；沒有那一列或裡面沒有可用的字時用新班的預設。
export function taskTypesOf(rows) {
  const value = rows.find(row => row.entity === 'setting' && row.key?.key === 'taskTypes')?.value?.value
  const types = Array.isArray(value) ? [...new Set(value.filter(type => typeof type === 'string' && type.trim() !== ''))] : []
  return types.length > 0 ? types : [...DEFAULT_TASK_TYPES]
}

export function subjectsOf(rows) {
  const value = rows.find(row => row.entity === 'setting' && row.key?.key === 'subjects')?.value?.value
  const subjects = Array.isArray(value) ? [...new Set(value.filter(subject => typeof subject === 'string' && subject.trim() !== ''))] : []
  return subjects.length > 0 ? subjects : [...DEFAULT_SUBJECTS]
}

export function exemptStudentsOf(roster, subject) {
  return roster.flatMap(({ id, seat, name, status, subjects }) => {
    if (status === 'home_study') return [{ id, seat, name, reason: '在家自學' }]
    if (status === 'enrolled' && subject && subjects.includes(subject)) return [{ id, seat, name, reason: subject }]
    return []
  }).sort((left, right) => {
    const a = left.seat ?? Number.POSITIVE_INFINITY
    const b = right.seat ?? Number.POSITIVE_INFINITY
    if (a !== b) return a - b
    return String(left.id).localeCompare(String(right.id))
  })
}

// 一份作業在在學村民之間的人數：待收、完成、分母（扣掉請假、免交、不參與）。
function countsOf(task, enrolled, submissions) {
  let pending = 0
  let done = 0
  let total = 0
  for (const student of enrolled) {
    const studentId = student.key.student_id
    const status = assignmentStatus(task, studentId, submissions.get(pairKey(task.key.task_id, studentId)))
    if (!hasAssignedStatus(status)) continue
    if (status === 'pending') pending++
    if (DONE.has(status)) done++
    if (!EXCUSED.has(status)) total++
  }
  return { pending, done, total }
}

function monthDay(date) {
  const [, month, day] = date.split('-').map(Number)
  return `${month}/${day}`
}

export function taskDeadlineResult(dueOn, date, today) {
  if (dueOn === date) return null
  const due = monthDay(dueOn)
  return {
    dueOn,
    jumpLabel: `跳到 ${due}`,
    deadline: `截止 ${due}${date === today ? '，今天的任務裡看不到' : ''}`,
  }
}

function cardOf(task, enrolled, submissions, date, today) {
  const taskId = task.key.task_id
  const title = taskName(task.value)
  const { pending, done, total } = countsOf(task, enrolled, submissions)
  const due = date === today ? '截止今天' : `截止 ${monthDay(date)}`
  const detail = `${due}｜待收 ${pending}｜完成 ${done}/${total}`
  const queued = (task.pendingOperations?.length ?? 0) > 0
  return {
    taskId,
    title,
    type: task.value.task_type,
    publishedOn: typeof task.value.published_on === 'string' ? task.value.published_on : '',
    pending,
    done,
    total,
    due,
    detail,
    queued,
    label: `${title}，${due}，待收 ${pending}，完成 ${done}/${total}${queued ? '，待送' : ''}`,
  }
}

// 順序：發布日由舊到新；同一天照作業名；再照作業編號。
export function compareTaskOrder(left, right) {
  if (left.publishedOn !== right.publishedOn) return left.publishedOn < right.publishedOn ? -1 : 1
  const byName = collator.compare(left.title, right.title)
  if (byName !== 0) return byName
  if (left.taskId === right.taskId) return 0
  return String(left.taskId) < String(right.taskId) ? -1 : 1
}

export function buildTodayTasks({ rows, date, today = date }) {
  if (!Array.isArray(rows)) throw new TypeError('rows 要是陣列')
  requireDate(date)
  requireDate(today)
  const of = entity => rows.filter(row => row.entity === entity && row.key && row.value)
  const students = of('student')
  const enrolled = students.filter(student => student.value.enrollment_status === 'enrolled')
  const submissions = new Map(of('submission').map(row => [pairKey(row.key.task_id, row.key.student_id), row.value]))
  const cards = of('task')
    .filter(task => task.value.due_on === date && task.value.voided !== true)
    .map(task => cardOf(task, enrolled, submissions, date, today))
    .sort(compareTaskOrder)
  const taskTypes = taskTypesOf(rows)
  const studentsById = new Map(students.map(row => [row.key.student_id, row.value]))
  const roster = defaultTaskAssigneeIds(students).map(id => {
    const { seat_number: seat, name } = studentsById.get(id)
    return { id, seat, name }
  })
  const exemptionRoster = students.map(({ key, value }) => ({
    id: key.student_id, seat: value.seat_number, name: value.name,
    status: value.enrollment_status, subjects: value.exempt_subjects ?? [],
  }))
  return {
    cards,
    form: { taskTypes, taskType: taskTypes[0], dueOn: nextDay(today), roster, assigneeCount: roster.length,
      subjects: subjectsOf(rows), exemptionRoster },
  }
}
