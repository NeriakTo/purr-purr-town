import { expect, it } from 'vitest'
import { periodLabel } from './payroll-preview.js'

it.each([
  ['once', null, '一次性'],
  ['2026-11-15', '2026-11-15', '2026/11/15'],
  ['2026-W46', '2026-11-09', '2026/11/09～2026/11/15'],
  ['2026-11', '2026-11-01', '2026 年 11 月'],
  ['115-1', null, '115-1'],
  ['合成期別', null, '合成期別'],
  ['2026-W46', '2026-02-30', '2026-W46'],
  ['2026-13', null, '2026-13'],
])('期別 %s 配開始日 %s 時顯示 %s', (period, first_day, label) => {
  expect(periodLabel({ period, first_day })).toBe(label)
})
