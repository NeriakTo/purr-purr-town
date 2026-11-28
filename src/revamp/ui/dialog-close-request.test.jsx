import * as React from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { closeDialog, createDialogStack, dialogStack, openDialog } from '../app/dialog-stack.js'
import DialogLayer from './DialogLayer.jsx'
import { installDialogGuards } from './dialog-guards.js'

vi.mock('react', async importOriginal => ({
  ...await importOriginal(),
  useEffect() {},
  useLayoutEffect() {},
  useId: () => 'title',
  useRef: current => ({ current }),
}))

vi.mock('../app/use-app.js', () => ({ useDialogStack: () => dialogStack.getStack() }))

beforeEach(() => vi.stubGlobal('React', React))

afterEach(() => {
  vi.unstubAllGlobals()
  while (dialogStack.closeTop()) { /* 清除測試視窗 */ }
  dialogStack.takePendingFocus()
})

test('按關閉鈕呼叫使用者關閉請求，處置前視窗仍開著', () => {
  const onRequestClose = vi.fn()
  const id = openDialog({ title: '測試視窗', onRequestClose })
  const frame = DialogLayer().props.children[0]
  const section = frame.type(frame.props).props.children
  const header = section.props.children[0]
  header.props.children[1].props.onClick()
  expect(onRequestClose).toHaveBeenCalledOnce()
  expect(dialogStack.getStack().at(-1).id).toBe(id)
  closeDialog(id)
  expect(onRequestClose).toHaveBeenCalledOnce()
})

test('共用鍵盤規則只把一次 Esc 交給上層，程式清理直接關閉', () => {
  const dialogs = createDialogStack()
  const onRequestClose = vi.fn()
  const below = dialogs.open({ title: '測試下層', onRequestClose })
  const above = dialogs.open({ title: '測試上層', onRequestClose })
  const events = new Map()
  const doc = {
    querySelector: () => ({}),
    addEventListener: (type, handler) => events.set(type, handler),
    removeEventListener: type => events.delete(type),
  }
  const uninstall = installDialogGuards(doc, dialogs)
  const escape = repeat => events.get('keydown')({ key: 'Escape', repeat, preventDefault() {}, stopPropagation() {} })
  escape(true)
  expect(onRequestClose).not.toHaveBeenCalled()
  escape(false)
  expect(onRequestClose).toHaveBeenCalledOnce()
  expect(dialogs.getStack().map(entry => entry.id)).toEqual([below, above])
  while (dialogs.closeTop()) { /* 切班清理視窗不發使用者請求 */ }
  expect(dialogs.getStack()).toEqual([])
  expect(onRequestClose).toHaveBeenCalledOnce()
  uninstall()
})

test('不允許 Esc 的上層不呼叫請求，普通視窗關閉照常', () => {
  const dialogs = createDialogStack()
  const onRequestClose = vi.fn()
  const below = dialogs.open({ title: '測試下層' })
  const above = dialogs.open({ title: '測試上層', closeOnEsc: false, onRequestClose })
  expect(dialogs.closeTop({ viaEscape: true })).toBe(false)
  expect(onRequestClose).not.toHaveBeenCalled()
  expect(dialogs.close(above)).toBe(true)
  expect(dialogs.closeTop({ viaEscape: true })).toBe(true)
  expect(dialogs.close(below)).toBe(false)
})
