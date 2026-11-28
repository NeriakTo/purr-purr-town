export const WEEKDAYS = [...'日一二三四五六']

// 日曆運算使用 UTC 的民用日期，避免在裝置切換夏令時間時跳掉日期格。
const civilDate = date => new Date(`${date}T00:00:00Z`)
const dayKey = date => date.toISOString().slice(0, 10)

export function formatJournalDate(date) {
  const day = civilDate(date)
  return `${day.getUTCMonth() + 1}/${day.getUTCDate()}（${WEEKDAYS[day.getUTCDay()]}）`
}

export function shiftMonth(month, offset) {
  const first = civilDate(`${month}-01`)
  first.setUTCMonth(first.getUTCMonth() + offset)
  return dayKey(first).slice(0, 7)
}

export function calendarDays(month, today, viewed) {
  const first = civilDate(`${month}-01`)
  const last = civilDate(`${shiftMonth(month, 1)}-01`)
  last.setUTCDate(0)
  const start = 1 - first.getUTCDay()
  const end = last.getUTCDate() + 6 - last.getUTCDay()

  return Array.from({ length: end - start + 1 }, (_, index) => {
    const day = new Date(first)
    day.setUTCDate(start + index)
    const date = dayKey(day)
    const adjacent = !date.startsWith(month)
    const number = day.getUTCDate()
    return {
      date,
      number,
      label: `${day.getUTCMonth() + 1} 月 ${number} 日`,
      weekend: index % 7 === 0 || index % 7 === 6,
      adjacent,
      today: !adjacent && date === today,
      selected: !adjacent && date === viewed,
    }
  })
}
