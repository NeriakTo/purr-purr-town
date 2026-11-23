import { expect, it } from 'vitest'
import { pendingDutyPayDates } from './board-progress.js'

it('從待送清單取出仍在發薪的日期，去除同日重複並略過其他操作', () => {
  const first = '2026-11-23'
  const second = '2026-11-24'
  expect(pendingDutyPayDates([
    { type: 'duty.pay', payload: { date: first }, status: 'sending' },
    { type: 'duty.pay', payload: { date: second }, status: 'queued' },
    { type: 'duty.pay', payload: { date: first }, status: 'paused' },
    { type: 'duty.set', payload: { date: '2026-11-25' }, status: 'queued' },
  ])).toEqual(new Set([first, second]))
})

it('待送清單為空時沒有發薪中的日期', () => {
  expect(pendingDutyPayDates([])).toEqual(new Set())
})
