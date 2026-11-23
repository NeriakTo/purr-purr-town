import { describe, expect, it } from 'vitest'
import { nextFocusIndex } from './dialog-guards.js'

describe('視窗內的 Tab 循環', () => {
  it('往後走到最後一個再回到第一個，往前走到第一個再回到最後一個', () => {
    expect(nextFocusIndex(3, 0, false)).toBe(1)
    expect(nextFocusIndex(3, 2, false)).toBe(0)
    expect(nextFocusIndex(3, 0, true)).toBe(2)
    expect(nextFocusIndex(3, 1, true)).toBe(0)
  })

  it('焦點不在任何控制項上時，往後從第一個開始、往前從最後一個開始', () => {
    expect(nextFocusIndex(3, -1, false)).toBe(0)
    expect(nextFocusIndex(3, -1, true)).toBe(2)
  })

  it('視窗裡沒有控制項時回 -1，由呼叫端把焦點留在視窗本身', () => {
    expect(nextFocusIndex(0, -1, false)).toBe(-1)
  })
})
