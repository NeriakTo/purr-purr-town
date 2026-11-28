import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { backToToday, showDay, useViewedDay } from './viewed-day.js'

vi.mock('../map/today.js', async importOriginal => ({
  ...await importOriginal(),
  useDeviceDate: () => '2030/01/15',
}))

afterEach(backToToday)

it('伺服器端快照跟隨裝置日期，忽略用戶端選取', () => {
  showDay('2030-01-18')
  function Probe() {
    const { date, today } = useViewedDay()
    return createElement('time', { dateTime: date }, today)
  }
  expect(renderToStaticMarkup(createElement(Probe))).toBe('<time dateTime="2030-01-15">2030-01-15</time>')
})
