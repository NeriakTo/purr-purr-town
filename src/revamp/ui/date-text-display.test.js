import process from 'node:process'
import { expect, it } from 'vitest'
import { shownDate, shownDateTime } from './date-text.js'

function inTimeZone(zone, check) {
  const original = process.env.TZ
  process.env.TZ = zone
  try {
    check()
  } finally {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  }
}

it('空日期顯示空白，其他代號保留原字串', () => {
  for (const value of [null, undefined, '']) expect(shownDate(value)).toBe('')
  for (const value of ['115-1', '2026-12', '2026-W46', '合成']) expect(shownDate(value)).toBe(value)
})

it.each(['America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Taipei'])('純日期在 %s 保留同一天', zone => {
  inTimeZone(zone, () => expect(shownDate('2026-12-09')).toBe('2026/12/09'))
})

it.each(['UTC', 'America/Los_Angeles'])('時間在 %s 固定換算為台北時間', zone => {
  inTimeZone(zone, () => {
    const iso = '2026-12-02T18:45:00Z'
    expect(shownDateTime(iso)).toBe('2026/12/03 02:45')
    expect(shownDateTime(Date.parse(iso))).toBe('2026/12/03 02:45')
    expect(shownDateTime('2026-12-31T16:00:00Z')).toBe('2027/01/01 00:00')
  })
})

it('無效時間與空值顯示空白', () => {
  for (const value of ['', null, undefined, '合成', NaN]) expect(shownDateTime(value)).toBe('')
})
