import { passbookPeriod, taipeiDate } from '../passport/passbook-model.js'
import { currencyOf } from '../plaza/plaza-model.js'

export const PERIOD_LABELS = Object.freeze({ all: '累計', midterm: '期中', final: '期末' })

const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && taipeiDate(value) === value

export function wealthPeriods(rows) {
  const setting = rows.find(row => row.entity === 'setting' && row.key.key === 'semesterPeriods')?.value?.value
  return ['midterm', 'final'].flatMap(key => {
    const { start, end } = setting?.[key] ?? {}
    return validDay(start) && validDay(end) && start <= end ? [{ key, start, end }] : []
  })
}

export function wealthModel({ rows, transactions, ledgerReady }) {
  const periods = ledgerReady ? wealthPeriods(rows) : []
  const accounts = new Map(rows.filter(row => row.entity === 'account').map(row => [row.key.student_id, row.value]))
  const groupsByStudent = new Map()
  for (const entry of transactions) {
    // 流水已寫入根交易的歸屬日期與增減；沿用存摺的日期邊界和十進位加總。
    const groups = groupsByStudent.get(entry.student_id) ?? []
    groups.push({ root: { effective_at: entry.effective_at }, entries: [entry] })
    groupsByStudent.set(entry.student_id, groups)
  }
  const students = rows.filter(row => row.entity === 'student' && row.value &&
    !['archived', 'transferred'].includes(row.value.enrollment_status)).map(({ key, value }) => {
    const id = key.student_id
    const account = accounts.get(id)
    const groups = groupsByStudent.get(id) ?? []
    const book = { periods, groups }
    const earned = Object.fromEntries(periods.map(({ key }) => [key, passbookPeriod(book, key).net]))
    // 班級尚未讀取流水時，已確認的帳戶累計仍可用。
    earned.all = ledgerReady ? passbookPeriod(book, 'all').net : account?.total_earned ?? 0
    return { id, number: value.seat_number, name: value.name, avatar: value.avatar, balance: account?.balance ?? 0, earned }
  })
  const className = rows.find(row => row.entity === 'class')?.value?.name
  const currency = currencyOf(rows)
  const pointName = rows.find(row => row.entity === 'setting' && row.key.key === 'currency')?.value?.value?.base?.name || '積分'
  return { className, currency, pointName, periods, students }
}

export function wealthRanking(students, mode) {
  const ranked = students.map(student => ({ ...student, totalEarned: student.earned[mode] }))
    .sort((a, b) => b.totalEarned - a.totalEarned || (a.number ?? Infinity) - (b.number ?? Infinity) || a.id.localeCompare(b.id))
  let rank = 1
  const rows = ranked.map((entry, index) => {
    if (index > 0 && entry.totalEarned !== ranked[index - 1].totalEarned) rank = index + 1
    return { ...entry, rank }
  })
  const total = passbookPeriod({
    periods: [],
    groups: [{ entries: rows.map(row => ({ earned_delta: row.totalEarned })) }],
  }, 'all').net
  return { rows, total }
}

export function wealthConversion(points, currency) {
  if (points <= 0) return ''
  const tier2 = Math.floor(points / currency.tier2Rate)
  const tier1 = Math.floor((points % currency.tier2Rate) / currency.tier1Rate)
  return [tier2 && `${tier2}${currency.tier2Icon}`, tier1 && `${tier1}${currency.tier1Icon}`].filter(Boolean).join(' ')
}
