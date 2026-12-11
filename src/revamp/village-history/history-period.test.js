import { expect, it } from 'vitest'
import { historyPeriod } from './history-model.js'

it.each([
  [{ start: '2026-11-25', end: '2026-11-28' }, '2026/11/25到2026/11/28截止的作業，共2份'],
  [{ start: '2026-11-25', end: '' }, '2026/11/25起截止的作業，共2份'],
  [{ start: '', end: '2026-11-28' }, '截至2026/11/28的作業，共2份'],
  [{ start: '', end: '' }, '共2份作業'],
])('村莊歷史區間 %j 顯示完整標頭', (filters, label) => {
  expect(historyPeriod(2, filters)).toBe(label)
})
