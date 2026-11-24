import { describe, expect, it } from 'vitest'
import { formatDeviceDate, machineDate } from './today.js'

describe('頂列的日期', () => {
  it('用這台裝置的年月日，月與日補成兩位數', () => {
    expect(formatDeviceDate(new Date(2026, 10, 15, 9, 30))).toBe('2026/11/15')
    expect(formatDeviceDate(new Date(2027, 0, 3, 0, 0))).toBe('2027/01/03')
    expect(formatDeviceDate(new Date(2026, 11, 31, 23, 59, 59))).toBe('2026/12/31')
  })

  it('不是有效日期時直接報錯，不畫出「NaN」', () => {
    expect(() => formatDeviceDate(new Date('不是日期'))).toThrow(TypeError)
    expect(() => formatDeviceDate('2026/11/15')).toThrow(TypeError)
  })

  it('機器讀的寫法把斜線換成連字號', () => {
    expect(machineDate('2026/11/15')).toBe('2026-11-15')
  })
})
