import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import Icon from '../src/revamp/ui/Icon.jsx'

// 共用小圖示的三個可選屬性（寬、高、2 倍圖）。不給時畫出來的樣子要和加屬性之前逐字相同。
// 測試設定沒有 React 外掛，.jsx 以傳統 JSX 轉成 React.createElement，所以先把 React 放到全域。
globalThis.React = React
const h = React.createElement

// React 19 在伺服器端繪製圖片時會在前面加一個預先載入的 <link>，那不是元件畫的東西，比對前拿掉。
const render = element => renderToStaticMarkup(element).replace(/^(?:<link [^>]*\/>)+/, '')

describe('共用小圖示的寬、高與 2 倍圖', () => {
  it('不給新屬性時和原本逐字相同：正方形格子、沒有 srcset', () => {
    expect(render(h(Icon, { src: '/a.png' })))
      .toBe('<span class="ppt-icon" style="width:24px;height:24px" aria-hidden="true"><img src="/a.png" alt="" width="24" height="24"/></span>')
    expect(render(h(Icon, { src: '/a.png', size: 18, alt: '圖' })))
      .toBe('<span class="ppt-icon" style="width:18px;height:18px"><img src="/a.png" alt="圖" width="18" height="18"/></span>')
  })

  it('給寬與高時格子和圖片都是那個大小（非正方形）', () => {
    const html = render(h(Icon, { src: '/b.png', width: 36, height: 26 }))
    expect(html).toBe('<span class="ppt-icon" style="width:36px;height:26px" aria-hidden="true"><img src="/b.png" alt="" width="36" height="26"/></span>')
  })

  it('只給寬或只給高時，另一邊照 size', () => {
    expect(render(h(Icon, { src: '/c.png', size: 20, width: 18 })))
      .toContain('style="width:18px;height:20px"')
    expect(render(h(Icon, { src: '/c.png', size: 20, height: 30 })))
      .toContain('style="width:20px;height:30px"')
  })

  it('給 2 倍圖時加上 srcset，1 倍是 src、2 倍是那張圖', () => {
    const html = render(h(Icon, { src: '/d.png', src2x: '/d@2x.png', width: 18, height: 20 }))
    expect(html).toBe('<span class="ppt-icon" style="width:18px;height:20px" aria-hidden="true"><img src="/d.png" srcSet="/d.png 1x, /d@2x.png 2x" alt="" width="18" height="20"/></span>')
  })
})
