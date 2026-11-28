import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { NestedActions, NestedButton } from './NestedActions.jsx'
import { openNestedDialog } from './nested-dialog.js'

// 巢狀確認小框的介面：經共用視窗開成小框樣式；content 拿到的 close 只關這一個；按鈕列與按鈕的結構。
// 外觀、焦點與 Esc 由 e2e/nested-dialog.spec.js 在瀏覽器驗。
globalThis.React = React
const h = React.createElement

afterEach(() => {
  while (dialogStack.closeTop()) { /* 清空這個測試開的視窗 */ }
  dialogStack.takePendingFocus()
})

const top = () => dialogStack.getStack().at(-1)

describe('openNestedDialog', () => {
  it('經共用視窗開成小框樣式，回傳視窗編號；Esc 預設可關、可以關掉', () => {
    const opener = { focus() {} }
    const id = openNestedDialog({ title: '測試小框', content: () => null, returnFocus: opener })
    expect(top()).toMatchObject({ id, title: '測試小框', variant: 'compact', closeOnEsc: true, returnFocus: opener })
    const blocked = openNestedDialog({ title: '測試小框二', content: () => null, closeOnEsc: false, returnFocus: null })
    expect(top()).toMatchObject({ id: blocked, closeOnEsc: false, returnFocus: null })
  })

  it('沒給 returnFocus 時照共用視窗的預設（開啟當下有焦點的元件；沒有畫面時是 null）', () => {
    openNestedDialog({ title: '測試小框', content: () => null })
    expect(top().returnFocus).toBeNull()
  })

  it('content 是函式：拿到的 close 只關這一個小框，底下的視窗與後開的小框都還在', () => {
    let closeFirst = null
    const below = openDialog({ title: '測試視窗', returnFocus: null })
    const first = openNestedDialog({ title: '第一個', returnFocus: null, content: ({ close }) => { closeFirst = close; return h('p', null, '測試內文') } })
    const second = openNestedDialog({ title: '第二個', returnFocus: null, content: () => null })
    const entry = dialogStack.getStack().find(item => item.id === first)
    expect(renderToStaticMarkup(entry.content)).toBe('<p>測試內文</p>')
    closeFirst()
    expect(dialogStack.getStack().map(item => item.id)).toEqual([below, second])
    closeFirst()
    expect(dialogStack.getStack().map(item => item.id)).toEqual([below, second])
  })

  it('標題要是非空字串、content 要是函式，否則丟 TypeError，不開任何視窗', () => {
    expect(() => openNestedDialog({ title: '', content: () => null })).toThrow(TypeError)
    expect(() => openNestedDialog({ title: '測試小框' })).toThrow(TypeError)
    expect(() => openNestedDialog({ title: '測試小框', content: h('p', null, '測試內文') })).toThrow(TypeError)
    expect(() => openNestedDialog()).toThrow(TypeError)
    expect(dialogStack.getStack()).toEqual([])
  })
})

describe('底部按鈕列與按鈕', () => {
  it('按鈕列是一個 div；一般按鈕是 .ppt-button，主要按鈕多一個類別，停用時加 disabled', () => {
    const html = renderToStaticMarkup(h(NestedActions, null,
      h(NestedButton, null, '測試取消'),
      h(NestedButton, { primary: true }, '測試確定'),
      h(NestedButton, { primary: true, disabled: true }, '測試停用'),
    ))
    expect(html).toBe('<div class="ppt-nested-actions">'
      + '<button type="button" class="ppt-button">測試取消</button>'
      + '<button type="button" class="ppt-button ppt-nested-button--primary">測試確定</button>'
      + '<button type="button" class="ppt-button ppt-nested-button--primary" disabled="">測試停用</button></div>')
  })
})
