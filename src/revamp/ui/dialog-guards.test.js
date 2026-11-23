import { describe, expect, it } from 'vitest'
import { installDialogGuards, nextFocusIndex } from './dialog-guards.js'

// 假的 document：只收捕獲階段的監聽，事件由測試直接送進去，看有沒有被攔下。
function setup({ open = true } = {}) {
  const listeners = new Map()
  const background = { name: '背景的同步指示' }
  const inside = { name: '視窗裡的按鈕' }
  const doc = {
    activeElement: null,
    addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]) },
    removeEventListener(type, listener) { listeners.set(type, (listeners.get(type) ?? []).filter(item => item !== listener)) },
    querySelector: selector => (selector === '[data-ppt-dialog="ppt-dialog-1"]' ? panel : null),
  }
  const panel = { contains: node => node === inside, focus() { doc.activeElement = panel } }
  const dialogs = { getStack: () => (open ? [{ id: 'ppt-dialog-1' }] : []), closeTop() {} }
  const uninstall = installDialogGuards(doc, dialogs)
  function fire(type, target, key) {
    const event = {
      type, target, key, shiftKey: false, blocked: false, stopped: false,
      preventDefault() { this.blocked = true },
      stopPropagation() { this.stopped = true },
    }
    for (const listener of listeners.get(type) ?? []) listener(event)
    return event
  }
  return { fire, background, inside, uninstall }
}

describe('視窗開著時背景的按鍵', () => {
  it('背景控制項上的 Enter 與空白鍵，按下與放開都被攔下，不會觸發動作', () => {
    const { fire, background } = setup()
    for (const key of ['Enter', ' ']) {
      for (const type of ['keydown', 'keyup']) {
        const event = fire(type, background, key)
        expect(event.blocked && event.stopped, `${type} ${JSON.stringify(key)}`).toBe(true)
      }
    }
  })

  it('視窗裡的 Enter 與空白鍵照常', () => {
    const { fire, inside } = setup()
    for (const key of ['Enter', ' ']) {
      for (const type of ['keydown', 'keyup']) {
        expect(fire(type, inside, key).blocked, `${type} ${JSON.stringify(key)}`).toBe(false)
      }
    }
  })

  it('沒有開著的視窗，或規則拆掉之後，背景的按鍵都不攔', () => {
    expect(setup({ open: false }).fire('keydown', { name: '背景' }, 'Enter').blocked).toBe(false)
    const { fire, background, uninstall } = setup()
    uninstall()
    expect(fire('keydown', background, 'Enter').blocked).toBe(false)
  })
})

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
