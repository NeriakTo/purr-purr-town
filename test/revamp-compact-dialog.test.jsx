import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createDialogStack } from '../src/revamp/app/dialog-stack.js'
import DialogLayer from '../src/revamp/ui/DialogLayer.jsx'

// 共用視窗的小框樣式（open 帶 variant 'compact'）：堆疊項目多一欄 variant；視窗層照它畫成巢狀確認小框。
// 不帶 variant 與帶 'window' 時，堆疊項目與畫出來的結構和加小框之前完全相同。
// 視窗層用伺服器端繪製成字串比對；焦點、Esc、疊層由 e2e/nested-dialog.spec.js 在瀏覽器驗。
globalThis.React = React
const h = React.createElement

const probe = vi.hoisted(() => ({ stack: [] }))
vi.mock('../src/revamp/app/use-app.js', () => ({ useDialogStack: () => probe.stack }))

function render(stack) {
  probe.stack = stack
  return renderToStaticMarkup(h(DialogLayer))
}

// React 產生的標題編號每次不同，比對前換成固定字。
const normalizeIds = html => {
  const ids = [...new Set([...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]))]
  return ids.reduce((out, id, index) => out.replaceAll(`"${id}"`, `"title-${index + 1}"`), html)
}

function openOne(options) {
  const dialogs = createDialogStack()
  dialogs.open({ title: '測試視窗', returnFocus: null, ...options })
  return dialogs.getStack()
}

// 加小框之前的一般視窗（M 級、有內容）畫出來的樣子。
const WINDOW_MARKUP = '<div class="ppt-dialogs"><div class="ppt-dialog-backdrop" style="z-index:50">'
  + '<section role="dialog" aria-modal="true" aria-labelledby="title-1" tabindex="-1" data-ppt-dialog="ppt-dialog-1" class="ppt-dialog ppt-dialog--m">'
  + '<header class="ppt-dialog__header"><h2 id="title-1" class="ppt-dialog__title">測試視窗</h2>'
  + '<button type="button" class="ppt-dialog__close" aria-label="關閉"><span aria-hidden="true">×</span></button></header>'
  + '<div class="ppt-dialog__body"><p>測試內文</p></div></section></div></div>'

describe('共用視窗的樣式欄位', () => {
  it('預設是 window，帶 compact 時存進堆疊項目；寬度欄位照舊', () => {
    expect(openOne({})[0]).toMatchObject({ variant: 'window', size: 'M', closeOnEsc: true })
    expect(openOne({ variant: 'window' })[0]).toMatchObject({ variant: 'window', size: 'M' })
    expect(openOne({ variant: 'compact' })[0]).toMatchObject({ variant: 'compact', size: 'M' })
    expect(Object.isFrozen(openOne({ variant: 'compact' })[0])).toBe(true)
  })

  it('其他值丟 TypeError，堆疊不變', () => {
    const dialogs = createDialogStack()
    for (const variant of ['dialog', 'Compact', '', null, 1, 'S']) {
      expect(() => dialogs.open({ title: '視窗', variant, returnFocus: null }), String(variant)).toThrow(TypeError)
    }
    expect(dialogs.getStack()).toEqual([])
  })
})

describe('視窗層照樣式欄位畫', () => {
  it('不帶 variant：和加小框之前相同（標題列、關閉鈕、role dialog、寬度類別）', () => {
    const html = render(openOne({ content: h('p', null, '測試內文') }))
    expect(normalizeIds(html)).toBe(WINDOW_MARKUP)
  })

  it('帶 window：和不帶時逐字相同；S、L 兩級的寬度類別照舊', () => {
    const plain = render(openOne({ content: h('p', null, '測試內文') }))
    expect(render(openOne({ variant: 'window', content: h('p', null, '測試內文') }))).toBe(plain)
    expect(render(openOne({ size: 'S' }))).toContain('class="ppt-dialog ppt-dialog--s"')
    expect(render(openOne({ size: 'L', variant: 'window' }))).toContain('class="ppt-dialog ppt-dialog--l"')
  })

  it('帶 compact：role alertdialog、aria-modal、aria-labelledby 指到最上面的 h2；類別有 ppt-dialog--compact；沒有關閉鈕與頂端標題列', () => {
    const html = render(openOne({ variant: 'compact', title: '測試小框', content: h('p', null, '測試內文') }))
    const section = html.match(/<section [^>]*>/)[0]
    expect(section).toContain('role="alertdialog"')
    expect(section).toContain('aria-modal="true"')
    expect(section).toContain('tabindex="-1"')
    expect(section).toContain('data-ppt-dialog="ppt-dialog-1"')
    expect(section).toContain('class="ppt-dialog ppt-dialog--compact"')
    const labelledBy = section.match(/aria-labelledby="([^"]+)"/)[1]
    expect(html).toContain(`${section}<h2 id="${labelledBy}" class="ppt-dialog--compact__title">測試小框</h2>`)
    expect(html).toContain('<div class="ppt-dialog--compact__body"><p>測試內文</p></div></section>')
    expect(html).not.toContain('關閉')
    expect(html).not.toContain('<header')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('ppt-dialog__body')
    expect(html).not.toMatch(/ppt-dialog--[sml]"/)
  })

  it('小框沒有內容時只有標題；小框疊在一般視窗上時，下層加 inert、層級照疊的順序', () => {
    expect(render(openOne({ variant: 'compact' }))).not.toContain('ppt-dialog--compact__body')
    const dialogs = createDialogStack()
    dialogs.open({ title: '測試視窗', returnFocus: null })
    dialogs.open({ title: '測試小框', variant: 'compact', returnFocus: null })
    const html = render(dialogs.getStack())
    const backdrops = [...html.matchAll(/<div class="ppt-dialog-backdrop"([^>]*)>/g)].map(match => match[1])
    expect(backdrops).toEqual([' inert="" style="z-index:50"', ' style="z-index:51"'])
    expect(html.indexOf('role="dialog"')).toBeLessThan(html.indexOf('role="alertdialog"'))
  })
})
