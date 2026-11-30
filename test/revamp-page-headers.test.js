import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import App from '../src/revamp/App.jsx'
import { EMPTY_SYNC_SUMMARY } from '../src/revamp/status/sync-summary.js'

// 頁首拆成兩頁各自的掛載點：小鎮地圖與工作畫面各有一個頁首元件，App.jsx 依目前頁面放對應的那一個。
// 測試設定沒有 React 外掛，.jsx 以傳統 JSX 轉成 React.createElement，所以先把 React 放到全域。
// 入口狀態與資料由替身提供，不開本機資料庫；畫面用伺服器端繪製成字串比對。
globalThis.React = React
const h = React.createElement

const probe = vi.hoisted(() => ({ app: null, summary: undefined, calls: [] }))

vi.mock('../src/revamp/app/use-app.js', () => ({
  useAppState: () => probe.app,
  useConfirmedRows: () => [{ key: { class_id: 'class-1' }, value: { name: '測試班' } }],
  useDialogStack: () => [],
  useProjectedRows: () => undefined,
  useSyncSummary: () => probe.summary,
}))

// 第三欄換成空的替身：測試工具內建的 vite 版本不認得頭像圖檔清單的 glob base 選項；這支測的是頁首，第三欄內容由村民廣場自己的測試負責。
vi.mock('../src/revamp/work/slots/PlazaSlot.jsx', () => ({ default: () => null }))
// 第二欄換成空的替身：標題列的立體小圖帶 2 倍圖，伺服器端繪製會把圖的預載連結插到最前面；這支測的是頁首，第二欄內容由今日任務自己的測試負責。
vi.mock('../src/revamp/work/slots/TodayTasksSlot.jsx', () => ({ default: () => null }))
// 第一欄上段換成空的替身：標題列的立體小圖也會產生預載連結，內容由村莊日誌自己的測試負責。
vi.mock('../src/revamp/work/slots/JournalSlot.jsx', () => ({ default: () => null }))
vi.mock('../src/revamp/work/slots/BoardSlot.jsx', () => ({ default: () => null }))
// 兩個頁首元件換成替身：記下哪一個被畫、拿到什麼，畫一個看得出是哪一頁的記號。
vi.mock('../src/revamp/app/slots/MapHeader.jsx', async () => {
  const { createElement } = await import('react')
  return { default: props => { probe.calls.push({ page: 'map', props }); return createElement('i', { 'data-probe-header': 'map' }) } }
})
vi.mock('../src/revamp/app/slots/WorkHeader.jsx', async () => {
  const { createElement } = await import('react')
  return { default: props => { probe.calls.push({ page: 'work', props }); return createElement('i', { 'data-probe-header': 'work' }) } }
})

const NOW = Date.UTC(2026, 10, 20, 2)
const reloginAction = () => {}

function inClass(page) {
  return { status: 'ready', login: { accountId: 'account-1' }, scope: { accountId: 'account-1', classId: 'class-1' }, page, reloginAction }
}

function renderApp(app, summary) {
  probe.app = app
  probe.summary = summary
  probe.calls = []
  return renderToStaticMarkup(h(App))
}

describe('頁首掛載點：App.jsx 依目前頁面放對應的頁首元件', () => {
  it.each([['map'], ['work']])('目前頁面是 %s 時只畫那一頁的頁首元件，放在 <header class="ppt-header"> 裡', page => {
    const html = renderApp(inClass(page), undefined)
    expect(html).toContain(`<header class="ppt-header"><i data-probe-header="${page}"></i></header>`)
    expect(probe.calls.map(call => call.page)).toEqual([page])
  })

  it('兩頁頁首拿到班名與同步摘要，沒有開「連線與待送」的入口', () => {
    const summary = { ...EMPTY_SYNC_SUMMARY, q: 2, checkedAt: NOW }
    for (const page of ['map', 'work']) {
      renderApp(inClass(page), summary)
      expect(probe.calls).toHaveLength(1)
      const props = probe.calls[0].props
      const { classroomName, summary: received } = props
      expect(classroomName).toBe('測試班')
      expect(received).toBe(summary)
      expect(props).not.toHaveProperty('onOpenConnection')
    }
  })

  it('橫幅區照舊留在頁首外面，由同一份同步摘要算出', () => {
    const summary = { ...EMPTY_SYNC_SUMMARY, login: true, q: 2, checkedAt: NOW }
    for (const page of ['map', 'work']) {
      const html = renderApp(inClass(page), summary)
      expect(probe.calls[0].props.summary).toBe(summary)
      expect(html).toContain(`<header class="ppt-header"><i data-probe-header="${page}"></i></header><div class="ppt-banners"><div class="ppt-banner" data-banner="login"`)
      expect(html).toMatch(/<strong class="ppt-banner__title">登入已到期<\/strong><button type="button" class="ppt-button ppt-banner__action">重新登入<\/button><\/div><\/div><main/)
    }
  })

  it('沒有目前班級時頁首是空的，兩個頁首元件都不畫', () => {
    const html = renderApp({ status: 'ready', login: null, scope: null, page: 'map', reloginAction }, undefined)
    expect(html).toContain('<div class="ppt-banners"></div><header class="ppt-header"></header>')
    expect(probe.calls).toEqual([])
  })
})

const SUMMARIES = [
  ['還沒有同步摘要', undefined, null],
  ['在線待送 2', { ...EMPTY_SYNC_SUMMARY, q: 2, checkedAt: NOW }, null],
  ['離線待送 2', { ...EMPTY_SYNC_SUMMARY, offline: true, q: 2, checkedAt: NOW }, '2 筆等連線'],
]

describe('兩頁的頁首僅在離線且有待送時顯示等連線筆數', () => {
  const cases = ['MapHeader', 'WorkHeader'].flatMap(name => SUMMARIES.map(scenario => [name, ...scenario]))
  it.each(cases)('%s：%s', async (name, label, summary, waitingText) => {
    const { default: Header } = await vi.importActual(`../src/revamp/app/slots/${name}.jsx`)
    const html = renderToStaticMarkup(h(Header, { classroomName: '測試班', summary }))
    expect(html).not.toMatch(/待送|已同步|請登入|登入已到期|同步暫停|卡住|要處理|送出有異常/)
    if (waitingText) {
      expect(html).toContain(`<span class="ppt-waiting-connection" data-sync-kind="offline" role="status"><span aria-hidden="true">⊘</span> ${waitingText}</span>`)
    } else {
      expect(html).not.toMatch(/data-sync-kind|等連線/)
    }
  })
})
