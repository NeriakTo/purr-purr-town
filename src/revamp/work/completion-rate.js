// 頁首的達成率（純函式，不讀資料庫、不碰畫面）。算法照現行頁首與任務總覽：
// - 只算截止日是 date、沒有作廢的作業，乘上在學（enrollment_status 是 enrolled）的村民；
// - 分子是準時、遲交、補交；分母扣掉請假與免交；
// - 待收、缺交，以及在學村民沒有這份作業的繳交列，都算未完成、留在分母；
// - 不參與的繳交（assignment_active 為 false）不進分子也不進分母；
// - 各份作業的分子分母加總後再相除；有作業但分母是 0 時是 0。
// 輸入的列只看 key 與 value，形狀照讀取格式的版本列（預估結果的列也一樣）。

export const NO_TASKS = 'no-tasks'

const DONE = new Set(['on_time', 'late', 'makeup'])
const EXCUSED = new Set(['leave', 'exempt'])
const DATE = /^\d{4}-\d{2}-\d{2}$/

function requireRows(rows, field) {
  if (!Array.isArray(rows)) throw new TypeError(`${field} 要是陣列`)
}

const submissionKey = (taskId, studentId) => JSON.stringify([taskId, studentId])

// 回傳 0 到 1 的比例；今天沒有作業時回 NO_TASKS。
export function completionRate({ tasks, submissions, students, date }) {
  requireRows(tasks, 'tasks')
  requireRows(submissions, 'submissions')
  requireRows(students, 'students')
  if (typeof date !== 'string' || !DATE.test(date)) throw new TypeError('date 要是 YYYY-MM-DD')

  const dueTasks = tasks.filter(row => row.value?.due_on === date && row.value?.voided !== true)
  if (dueTasks.length === 0) return NO_TASKS
  const enrolled = students.filter(row => row.value?.enrollment_status === 'enrolled')
  const byKey = new Map(submissions.map(row => [submissionKey(row.key?.task_id, row.key?.student_id), row.value]))

  let done = 0
  let counted = 0
  for (const task of dueTasks) {
    for (const student of enrolled) {
      const submission = byKey.get(submissionKey(task.key.task_id, student.key.student_id))
      if (submission?.assignment_active === false) continue
      if (EXCUSED.has(submission?.status)) continue
      counted++
      if (DONE.has(submission?.status)) done++
    }
  }
  return counted === 0 ? 0 : done / counted
}

// 百分比，四捨五入到整數；沒有作業是 0。
// 先取 12 位有效數字再四捨五入，避開小數運算的誤差（例如 7/40 乘 100 算出 17.499999…，應該是 17.5、進位成 18）。
export function ratePercent(rate) {
  if (rate === NO_TASKS) return 0
  if (typeof rate !== 'number' || !(rate >= 0 && rate <= 1)) throw new TypeError('達成率要是 0 到 1 的數字')
  return Math.round(Number((rate * 100).toPrecision(12)))
}

// 從整班的列（確認列或預估結果的列）挑出算達成率要的三種。
export function rateRowsOf(rows) {
  return {
    tasks: rows.filter(row => row.entity === 'task'),
    submissions: rows.filter(row => row.entity === 'submission'),
    students: rows.filter(row => row.entity === 'student'),
  }
}
