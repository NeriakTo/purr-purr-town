import { describe, expect, it, vi } from 'vitest'
import { createDialogStack } from './dialog-stack.js'

describe('共用視窗的堆疊', () => {
  it('依開啟順序疊起來，關閉只拿掉指定的那一層', () => {
    const dialogs = createDialogStack()
    const listener = vi.fn()
    dialogs.subscribe(listener)
    const first = dialogs.open({ title: '第一層', returnFocus: null })
    const second = dialogs.open({ title: '第二層', size: 'S', returnFocus: null })
    expect(dialogs.getStack().map(entry => entry.title)).toEqual(['第一層', '第二層'])
    expect(dialogs.getStack()[0]).toMatchObject({ id: first, size: 'M', closeOnEsc: true, content: null })
    expect(dialogs.close(first)).toBe(true)
    expect(dialogs.getStack().map(entry => entry.id)).toEqual([second])
    expect(dialogs.close(first)).toBe(false)
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('關閉後記下要歸還焦點的元件，取一次就清空', () => {
    const dialogs = createDialogStack()
    const opener = { focus: vi.fn() }
    const id = dialogs.open({ title: '視窗', returnFocus: opener })
    expect(dialogs.takePendingFocus()).toBeNull()
    dialogs.close(id)
    expect(dialogs.takePendingFocus()).toBe(opener)
    expect(dialogs.takePendingFocus()).toBeNull()
  })

  it('只關最上面那一層；最上層不接受 Esc 時不關', () => {
    const dialogs = createDialogStack()
    dialogs.open({ title: '第一層', returnFocus: null })
    dialogs.open({ title: '擋住的', closeOnEsc: false, returnFocus: null })
    expect(dialogs.closeTop({ viaEscape: true })).toBe(false)
    expect(dialogs.getStack()).toHaveLength(2)
    expect(dialogs.closeTop()).toBe(true)
    expect(dialogs.closeTop({ viaEscape: true })).toBe(true)
    expect(dialogs.getStack()).toEqual([])
    expect(dialogs.closeTop()).toBe(false)
  })

  it('同一個代號的視窗已開著時不重複開', () => {
    const dialogs = createDialogStack()
    const first = dialogs.open({ title: '連線與待送', key: 'connection', returnFocus: null })
    expect(dialogs.open({ title: '連線與待送', key: 'connection', returnFocus: null })).toBe(first)
    expect(dialogs.getStack()).toHaveLength(1)
  })

  it('標題與寬度要合法', () => {
    const dialogs = createDialogStack()
    expect(() => dialogs.open({ title: '' })).toThrow(TypeError)
    expect(() => dialogs.open({ title: '視窗', size: 'XL' })).toThrow(TypeError)
  })
})
