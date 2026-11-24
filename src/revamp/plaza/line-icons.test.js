import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import LineIcon from './LineIcon.jsx'
import { LINE_ICONS } from './line-icons.js'

// 線條圖示表和設計稿 D-共用.js 第 18 到 38 行逐字相同（下面是那幾行的原文，由工具從設計稿複製，不手打）；
// 唯一的差別是 flag 那一條拿掉 var(--flag,…) 的備用色碼。
globalThis.React = React

const DESIGN_SOURCE = String.raw`
    pend: '<circle cx="8" cy="8" r="5.25"/>',
    ok: '<path d="M3.5 8.6l3 3 6-7.2"/>',
    late: '<circle cx="8" cy="8" r="5.75"/><path d="M8 4.6V8l2.6 1.6"/>',
    miss: '<path d="M4.3 4.3l7.4 7.4M11.7 4.3l-7.4 7.4"/>',
    leave: '<path d="M10.6 2.4a5.9 5.9 0 1 0 3.1 9.9A4.8 4.8 0 0 1 10.6 2.4z" fill="currentColor" stroke-width="1.2"/>',
    ex: '<circle cx="8" cy="8" r="5.75"/><path d="M4 12l8-8"/>',
    re: '<path d="M12.6 8.4A4.7 4.7 0 1 1 11 4.6"/><path d="M11.8 1.9v3.3H8.5"/>',
    prop: '<path d="M5.5 6.1a2.6 2.6 0 1 1 3.7 2.3c-.8.4-1.2.9-1.2 1.8v.5"/><circle cx="8" cy="13.1" r="1.1" fill="currentColor" stroke="none"/>',
    na: '<path d="M4 8h8"/>',
    up: '<path d="M8 13V3.8M4.4 7.4L8 3.8l3.6 3.6"/><path d="M4 14h8" stroke-width="1.5"/>',
    warn: '<path d="M8 3v6.6"/><circle cx="8" cy="12.9" r="1.2" fill="currentColor" stroke="none"/>',
    star: '<path d="M8 2.2l1.7 3.6 3.9.5-2.9 2.7.8 3.9L8 11l-3.5 1.9.8-3.9-2.9-2.7 3.9-.5z" stroke-width="1.6"/>',
    gear: '<circle cx="8" cy="8" r="2.1"/><path d="M8 1.6v2.1M8 12.3v2.1M1.6 8h2.1M12.3 8h2.1M3.5 3.5L5 5M11 11l1.5 1.5M3.5 12.5L5 11M11 5l1.5-1.5"/><circle cx="8" cy="8" r="4.6"/>',
    chevR: '<path d="M6.2 3.8L10.4 8l-4.2 4.2"/>',
    chevL: '<path d="M9.8 3.8L5.6 8l4.2 4.2"/>',
    chevD: '<path d="M3.8 6.2L8 10.4l4.2-4.2"/>',
    plus: '<path d="M8 3.2v9.6M3.2 8h9.6"/>',
    burger: '<path d="M3 4.5h10M3 8h10M3 11.5h10"/>',
    flag: '<path d="M4.2 14.5V2"/><path d="M4.8 2.6h8.2l-2.1 3.1 2.1 3.1H4.8z" fill="var(--flag,#4C93C6)" stroke-width="1.4"/>'
`

const ENTRY = /^\s*(\w+): '([^']*)',?$/
const designTable = Object.fromEntries(DESIGN_SOURCE.trim().split('\n').map(line => {
  const match = ENTRY.exec(line)
  if (!match) throw new Error(`原文認不得：${line}`)
  return [match[1], match[2]]
}))

describe('狀態與操作的線條圖示', () => {
  it('名稱與順序和設計稿相同，路徑字串逐字相同；flag 只差拿掉的備用色碼', () => {
    expect(Object.keys(LINE_ICONS)).toEqual(Object.keys(designTable))
    for (const [name, markup] of Object.entries(designTable)) {
      const expected = name === 'flag' ? markup.replace('var(--flag,#4C93C6)', 'var(--flag)') : markup
      expect(LINE_ICONS[name], name).toBe(expected)
    }
    expect(LINE_ICONS.flag).not.toBe(designTable.flag)
  })

  it('八種繳交狀態加「沒有這份作業」九個形狀都在表裡；表裡沒有色碼', () => {
    for (const name of ['pend', 'ok', 'late', 'miss', 'leave', 'ex', 're', 'prop', 'na']) expect(LINE_ICONS[name], name).toEqual(expect.any(String))
    for (const markup of Object.values(LINE_ICONS)) expect(markup).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
  })

  it('畫出來是 16×16、線寬 2、顏色跟著字，對螢幕閱讀器隱藏、不能拿到焦點', () => {
    const html = renderToStaticMarkup(React.createElement(LineIcon, { name: 'ok', className: 'x' }))
    expect(html).toBe(`<svg class="ppt-line-icon x" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${LINE_ICONS.ok}</svg>`)
  })

  it('沒有這個名稱時丟錯', () => {
    expect(() => renderToStaticMarkup(React.createElement(LineIcon, { name: 'nope' }))).toThrow('沒有這個線條圖示')
  })
})
