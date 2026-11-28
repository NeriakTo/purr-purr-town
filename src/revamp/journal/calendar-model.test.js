import { expect, it } from 'vitest'
import { calendarDays, formatJournalDate, shiftMonth } from './calendar-model.js'

it.each([
  ['2026-02', 28, '2026-02-01', '2026-02-28'],
  ['2026-11', 35, '2026-11-01', '2026-12-05'],
  ['2026-08', 42, '2026-07-26', '2026-09-05'],
  ['2024-02', 35, '2024-01-28', '2024-03-02'],
])('%s 只補完週日到週六的整週', (month, count, first, last) => {
  const days = calendarDays(month, '2026-11-15', '2026-11-18')
  expect(days).toHaveLength(count)
  expect(days.at(0)).toMatchObject({ date: first, weekend: true })
  expect(days.at(-1)).toMatchObject({ date: last, weekend: true })
  expect(days.filter(day => day.weekend)).toHaveLength(count / 7 * 2)
  expect(days.filter(day => day.adjacent).every(day => !day.date.startsWith(month))).toBe(true)
})

it('今天與所看日期各自標記，鄰月不畫選取圈', () => {
  const days = calendarDays('2026-11', '2026-11-15', '2026-11-18')
  expect(days.filter(day => day.today).map(day => day.date)).toEqual(['2026-11-15'])
  expect(days.filter(day => day.selected).map(day => day.date)).toEqual(['2026-11-18'])
  expect(days.find(day => day.date === '2026-12-01')).toMatchObject({ adjacent: true, weekend: false, label: '12 月 1 日' })
  expect(calendarDays('2026-12', '2026-11-15', '2026-11-30').some(day => day.selected)).toBe(false)
})

it('換月雙向跨年，日期列用不補零的月日與單字星期', () => {
  expect(shiftMonth('2026-12', 1)).toBe('2027-01')
  expect(shiftMonth('2026-01', -1)).toBe('2025-12')
  expect(formatJournalDate('2026-01-01')).toBe('1/1（四）')
  expect(formatJournalDate('2026-11-15')).toBe('11/15（日）')
})
