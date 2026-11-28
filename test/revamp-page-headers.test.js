import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../src/revamp/App.jsx'
import { closeDialog, dialogStack } from '../src/revamp/app/dialog-stack.js'
import { EMPTY_SYNC_SUMMARY } from '../src/revamp/status/sync-summary.js'
import SyncIndicator from '../src/revamp/ui/SyncIndicator.jsx'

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

afterEach(() => {
  for (const entry of dialogStack.getStack()) closeDialog(entry.id)
})

describe('頁首掛載點：App.jsx 依目前頁面放對應的頁首元件', () => {
  it.each([['map'], ['work']])('目前頁面是 %s 時只畫那一頁的頁首元件，放在 <header class="ppt-header"> 裡', page => {
    const html = renderApp(inClass(page), undefined)
    expect(html).toContain(`<header class="ppt-header"><i data-probe-header="${page}"></i></header>`)
    expect(probe.calls.map(call => call.page)).toEqual([page])
  })

  it('頁首元件拿到班名、同步摘要與開「連線與待送」的函式', () => {
    const summary = { ...EMPTY_SYNC_SUMMARY, q: 2, checkedAt: NOW }
    for (const page of ['map', 'work']) {
      renderApp(inClass(page), summary)
      expect(probe.calls).toHaveLength(1)
      const { classroomName, summary: received, onOpenConnection } = probe.calls[0].props
      expect(classroomName).toBe('測試班')
      expect(received).toBe(summary)
      const opener = { id: `opener-${page}` }
      onOpenConnection(opener)
      const [entry] = dialogStack.getStack()
      expect(entry).toMatchObject({ key: 'connection', title: '連線與待送', returnFocus: opener })
      closeDialog(entry.id)
    }
  })

  it('橫幅區照舊留在頁首外面，由同一份同步摘要算出', () => {
    const html = renderApp(inClass('work'), { ...EMPTY_SYNC_SUMMARY, offline: true, q: 2, checkedAt: NOW })
    expect(html).toMatch(/^<div class="ppt-app"[^>]*><div class="ppt-shell"><div class="ppt-banners"><div class="ppt-banner" data-banner="offline"/)
    expect(html).toContain('</div></div><header class="ppt-header"><i data-probe-header="work"></i></header>')
  })

  it('沒有目前班級時頁首是空的，兩個頁首元件都不畫', () => {
    const html = renderApp({ status: 'ready', login: null, scope: null, page: 'map', reloginAction }, undefined)
    expect(html).toContain('<div class="ppt-banners"></div><header class="ppt-header"></header>')
    expect(probe.calls).toEqual([])
  })
})

const SUMMARIES = [
  ['還沒有同步摘要', undefined],
  ['待送 2', { ...EMPTY_SYNC_SUMMARY, q: 2, checkedAt: NOW }],
  ['離線', { ...EMPTY_SYNC_SUMMARY, offline: true, q: 2, checkedAt: NOW }],
]

// 兩頁的頁首都已依需求改寫成第 4 版深色切面（外觀由 e2e/map-topbar.spec.js 與 e2e/work-header.spec.js 驗），
// 不再和拆開前逐字相同；這裡驗兩頁照舊帶同一份同步指示：有摘要時畫出和直接畫同步指示相同的那一段，沒有摘要時不畫。
describe('兩頁的頁首照舊帶同一份同步指示', () => {
  const cases = ['MapHeader', 'WorkHeader'].flatMap(name => SUMMARIES.map(([label, summary]) => [name, label, summary]))
  it.each(cases)('%s：%s', async (name, label, summary) => {
    const { default: Header } = await vi.importActual(`../src/revamp/app/slots/${name}.jsx`)
    const html = renderToStaticMarkup(h(Header, { classroomName: '測試班', summary, onOpenConnection: () => {} }))
    if (summary) expect(html).toContain(renderToStaticMarkup(h(SyncIndicator, { summary, onOpen: () => {} })))
    else expect(html).not.toContain('data-sync-kind')
  })
})
