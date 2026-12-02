import { ratePercent } from '../work/completion-rate.js'
import { assignmentStatus, hasAssignedStatus, NOT_ASSIGNED } from '../read/task-assignments.js'

export { NOT_ASSIGNED }

// 村民廣場要顯示的每一個值（純函式，不讀資料庫、不碰畫面）。
// 輸入整班的列（預估結果的列，形狀照讀取格式的版本列；pendingOperations 是還沒送到的變更）與日期 YYYY-MM-DD。
// 輸出：標題列五格、各小隊、待分配、在家自學、轉出與封存，以及每張卡要顯示的值。畫面元件只讀這裡的結果。

const DONE = new Set(['on_time', 'late', 'makeup'])
const EXCUSED = new Set(['leave', 'exempt'])
const DATE = /^\d{4}-\d{2}-\d{2}$/
const FLAG_CODE = /^[a-f]$/i
const DEPARTED = new Set(['transferred', 'archived'])

// 舊資料讀法。需要辨認發布範圍的畫面用 assignmentStatus。
export function statusOf(submission) {
  return assignmentStatus(undefined, undefined, submission)
}

// 新班的貨幣預設（同 server/db-v2/sql/377-class-create-defaults.sql 的 currency）。
const DEFAULT_CURRENCY = Object.freeze({ baseIcon: '💎', tier1Rate: 100, tier1Icon: '🐟', tier2Rate: 1000, tier2Icon: '🍪' })

const iconOr = (value, fallback) => (typeof value === 'string' ? value : fallback)
function rateOr(value, fallback) {
  const rate = Number.parseInt(value, 10)
  return rate > 0 ? rate : fallback
}

// 匯率與圖示：讀 setting 列 key 是 currency 的值；沒有那一列或欄位不合理時用新班的預設。
export function currencyOf(rows) {
  const setting = rows.find(row => row.entity === 'setting' && row.key?.key === 'currency')?.value?.value
  if (!setting || typeof setting !== 'object') return { ...DEFAULT_CURRENCY }
  return {
    baseIcon: iconOr(setting.base?.icon, DEFAULT_CURRENCY.baseIcon),
    tier1Rate: rateOr(setting.tier1?.rate, DEFAULT_CURRENCY.tier1Rate),
    tier1Icon: iconOr(setting.tier1?.icon, DEFAULT_CURRENCY.tier1Icon),
    tier2Rate: rateOr(setting.tier2?.rate, DEFAULT_CURRENCY.tier2Rate),
    tier2Icon: iconOr(setting.tier2?.icon, DEFAULT_CURRENCY.tier2Icon),
  }
}

// 餘額徽章：滿貓餅乾的匯率寫個數、滿小魚乾的匯率寫條數、其餘寫積分；餘額大於 0 才有。
export function balanceBadge(balance, currency) {
  if (typeof balance !== 'number' || !Number.isFinite(balance) || balance <= 0) return null
  if (balance >= currency.tier2Rate) return `${Math.floor(balance / currency.tier2Rate)}${currency.tier2Icon}`
  if (balance >= currency.tier1Rate) return `${Math.floor(balance / currency.tier1Rate)}${currency.tier1Icon}`
  return `${balance}${currency.baseIcon}`
}

const pairKey = (taskId, studentId) => JSON.stringify([taskId, studentId])
export function plazaTaskStatus({ tasks, submissions }, taskId, studentId) {
  const task = tasks.get(taskId)
  return task ? assignmentStatus(task, studentId, submissions.get(pairKey(taskId, studentId))) : NOT_ASSIGNED
}

export function plazaTaskIsQueued({ queuedSubmissions }, taskId, studentId) {
  return queuedSubmissions.has(pairKey(taskId, studentId))
}
const flagOf = code => (typeof code === 'string' && FLAG_CODE.test(code) ? code.toLowerCase() : 'none')
const hasGroup = code => typeof code === 'string' && code !== ''

function bySeat(left, right) {
  const a = left.value.seat_number ?? Number.POSITIVE_INFINITY
  const b = right.value.seat_number ?? Number.POSITIVE_INFINITY
  if (a !== b) return a - b
  return String(left.key.student_id).localeCompare(String(right.key.student_id))
}

// 一位村民在今天那幾份作業的狀態（不參與的那一份拿掉）。
function todayStatuses(studentId, dueTasks, submissions) {
  return dueTasks
    .map(task => assignmentStatus(task, studentId, submissions.get(pairKey(task.key.task_id, studentId))))
    .filter(hasAssignedStatus)
}

function progressOf(statuses) {
  const total = statuses.filter(status => !EXCUSED.has(status)).length
  const done = statuses.filter(status => DONE.has(status)).length
  return { done, total, complete: total > 0 && done === total }
}

function cardLabel(card) {
  const parts = [card.title]
  if (card.markers.overdue) parts.push('欠交')
  if (card.markers.homeStudy) parts.push('在家自學')
  if (card.markers.pending) parts.push('待送')
  if (card.progress) parts.push(`今天的作業完成數 ${card.progress.done}/${card.progress.total}`)
  if (card.balance) parts.push(`餘額 ${card.balance}`)
  return parts.join('，')
}

function requireInput(rows, date, today) {
  if (!Array.isArray(rows)) throw new TypeError('rows 要是陣列')
  if (typeof date !== 'string' || !DATE.test(date)) throw new TypeError('date 要是 YYYY-MM-DD')
  if (typeof today !== 'string' || !DATE.test(today)) throw new TypeError('today 要是 YYYY-MM-DD')
}

export function buildPlaza({ rows, date, today = date }) {
  requireInput(rows, date, today)
  const of = entity => rows.filter(row => row.entity === entity && row.value && row.key)
  const students = of('student').sort(bySeat)
  const liveTasks = of('task').filter(task => task.value.voided !== true && typeof task.value.due_on === 'string')
  const tasks = new Map(liveTasks.map(row => [row.key.task_id, row]))
  const dueTasks = liveTasks.filter(task => task.value.due_on === date)
  const pastTasks = liveTasks.filter(task => task.value.due_on < today)
  const submissionRows = of('submission')
  const submissions = new Map(submissionRows.map(row => [pairKey(row.key.task_id, row.key.student_id), row.value]))
  const queuedSubmissions = new Set(submissionRows.filter(row => row.pendingOperations?.length)
    .map(row => pairKey(row.key.task_id, row.key.student_id)))
  const balances = new Map(of('account').map(row => [row.key.student_id, row.value.balance]))
  const groups = new Map(of('group').map(row => [row.key.group_key, row.value]))
  const currency = currencyOf(rows)
  const queued = new Set(rows.filter(row => row.key?.student_id !== undefined && row.pendingOperations?.length > 0).map(row => row.key.student_id))
  const hasTasks = dueTasks.length > 0

  function cardOf(student, flag) {
    const id = student.key.student_id
    const { name = '', seat_number: seat = null, avatar = null, enrollment_status: enrollment } = student.value
    const enrolled = enrollment === 'enrolled'
    const overdue = enrolled && pastTasks.some(task => {
      const status = assignmentStatus(task, id, submissions.get(pairKey(task.key.task_id, id)))
      return hasAssignedStatus(status) && !DONE.has(status)
    })
    const statuses = enrolled ? todayStatuses(id, dueTasks, submissions) : []
    const card = {
      studentId: id,
      seat,
      name,
      avatar,
      flag,
      title: seat === null ? name : `${seat}號 ${name}`,
      inactive: !enrolled,
      markers: { overdue, homeStudy: enrollment === 'home_study', pending: queued.has(id) },
      progress: statuses.length ? progressOf(statuses) : null,
      balance: balanceBadge(balances.get(id), currency),
    }
    return { ...card, label: cardLabel(card) }
  }

  const enrolled = students.filter(student => student.value.enrollment_status === 'enrolled')
  const counts = { allDone: 0, hasLate: 0, incomplete: 0, allLeave: 0, pending: 0 }
  for (const student of enrolled) {
    const statuses = todayStatuses(student.key.student_id, dueTasks, submissions)
    const counted = statuses.filter(status => !EXCUSED.has(status))
    if (counted.length > 0 && counted.every(status => DONE.has(status))) counts.allDone++
    if (statuses.some(status => status === 'late')) counts.hasLate++
    if (counted.some(status => !DONE.has(status))) counts.incomplete++
    if (statuses.length > 0 && statuses.every(status => status === 'leave')) counts.allLeave++
    if (statuses.some(status => status === 'pending')) counts.pending++
  }

  const codes = [...new Set(enrolled.map(student => student.value.group_key).filter(hasGroup))].sort()
  const squads = codes.map(code => {
    const members = enrolled.filter(student => student.value.group_key === code)
    let done = 0
    let counted = 0
    for (const member of members) {
      for (const status of todayStatuses(member.key.student_id, dueTasks, submissions)) {
        if (EXCUSED.has(status)) continue
        counted++
        if (status === 'on_time') done++
      }
    }
    const group = groups.get(code)
    const leader = members.find(student => student.key.student_id === group?.leader_student_id)
    const ratio = counted === 0 ? 0 : done / counted
    return {
      code,
      name: typeof group?.name === 'string' && group.name !== '' ? group.name : `${code} 小隊`,
      leaderName: leader ? leader.value.name ?? '' : null,
      flag: flagOf(code),
      done,
      counted,
      ratio,
      percent: ratePercent(ratio),
      allOnTime: counted > 0 && done === counted,
      cards: members.map(member => cardOf(member, flagOf(code))),
    }
  })

  const outsideSquadCard = student => cardOf(student, 'none')
  return {
    hasTasks,
    taskStatuses: { tasks, submissions, queuedSubmissions },
    counts,
    squads,
    unassigned: enrolled.filter(student => !hasGroup(student.value.group_key)).map(outsideSquadCard),
    homeStudy: students.filter(student => student.value.enrollment_status === 'home_study').map(outsideSquadCard),
    departed: students.filter(student => DEPARTED.has(student.value.enrollment_status)).map(outsideSquadCard),
  }
}
