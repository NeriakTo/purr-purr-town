import { describe, expect, it } from 'vitest'
import { bannerContent, formatMonthDay, SEVEN_DAYS_MS, SYNC_KINDS, syncBanners, syncIndicator, syncKind } from './sync-rules.js'
import { EMPTY_SYNC_SUMMARY } from './sync-summary.js'

const NOW = new Date(2026, 10, 23, 9, 0).getTime()
const summary = patch => ({ ...EMPTY_SYNC_SUMMARY, ...patch })

// 七種指示各自單獨成立時的摘要。
const ONLY = {
  offline: { offline: true },
  login: { login: true },
  pause: { pause: true, q: 1 },
  stuck: { stuck: 2, q: 3 },
  issue: { issues: 4 },
  q: { q: 5 },
  ok: {},
}
const PRIORITY = ['offline', 'login', 'pause', 'stuck', 'issue', 'q', 'ok']

function combine(kinds) {
  return summary(Object.assign({}, ...kinds.map(kind => ONLY[kind])))
}

function* allCombinations(kinds) {
  for (let mask = 0; mask < 2 ** kinds.length; mask++) yield kinds.filter((_, index) => mask & (1 << index))
}

describe('頁首同步指示的先後', () => {
  it('種類與先後是離線、請登入、同步暫停、卡住、要處理、待送、已同步', () => {
    expect(SYNC_KINDS).toEqual(PRIORITY)
  })

  it('七種各自單獨成立時回對應的種類', () => {
    for (const kind of PRIORITY) expect(syncKind(combine([kind])), kind).toBe(kind)
  })

  it('兩兩同時成立時回先後在前的那一種（含相鄰的六組）', () => {
    for (let high = 0; high < PRIORITY.length; high++) {
      for (let low = high + 1; low < PRIORITY.length; low++) {
        const pair = [PRIORITY[high], PRIORITY[low]]
        expect(syncKind(combine(pair)), pair.join('＋')).toBe(PRIORITY[high])
      }
    }
  })

  it('七種全部成立時回離線', () => {
    expect(syncKind(combine(PRIORITY))).toBe('offline')
  })
})

describe('頁首同步指示的文字', () => {
  const labels = {
    ok: ['✓', '已同步'], q: ['⇡', '待送 5'], stuck: ['!', '卡住 2'], issue: ['!', '要處理 4'],
    offline: ['⊘', '離線'], pause: ['!', '同步暫停'], login: ['!', '請登入'],
  }

  it('照線框圖的小符號與文字，待送、卡住、要處理帶數字，其他四種不帶', () => {
    for (const kind of PRIORITY) {
      const indicator = syncIndicator(combine([kind]))
      expect(indicator).toEqual({ kind, glyph: labels[kind][0], label: labels[kind][1] })
      expect(/\d/.test(indicator.label), kind).toBe(['q', 'stuck', 'issue'].includes(kind))
    }
  })

  it('每一種都不超過四個中文字加數字', () => {
    for (const kind of PRIORITY) {
      const words = syncIndicator(combine([kind])).label.replace(/[\d\s]/g, '')
      expect(words, kind).toMatch(/^[一-鿿]{1,4}$/)
    }
    expect(syncIndicator(summary({ issues: 128 })).label).toBe('要處理 128')
  })
})

describe('最上方橫幅', () => {
  const view = { id: 'view', label: '查看', disabled: false }

  it('離線出離線那一條並帶待送筆數；同時登入到期時多一句', () => {
    expect(syncBanners(summary({ offline: true, q: 3 }), NOW)).toEqual([{
      kind: 'offline', title: '離線中', detail: '資料已存在這台裝置，待送 3 筆，連線後自動送出', extra: null, note: null, actions: [],
    }])
    const [banner] = syncBanners(summary({ offline: true, login: true, q: 3 }), NOW)
    expect(banner.kind).toBe('offline')
    expect(banner.extra).toBe('恢復連線後要重新登入')
  })

  it('請登入出登入到期那一條，按鈕是「重新登入」', () => {
    expect(syncBanners(summary({ login: true, q: 2 }), NOW)).toEqual([{
      kind: 'login', title: '登入已到期', detail: '待送 2 筆都還在這台裝置，重新登入後自動送出', extra: null, note: null,
      actions: [{ id: 'relogin', label: '重新登入', disabled: false }],
    }])
  })

  it('同步暫停那一條寫出後面幾筆在等', () => {
    expect(syncBanners(summary({ pause: true, q: 5, wait: 4 }), NOW)).toEqual([{
      kind: 'pause', title: '同步暫停', detail: '伺服器連續出錯，後面 4 筆在等', extra: null, note: null, actions: [view],
    }])
  })

  it('要處理那一條只有標題與「查看」，不放第二句', () => {
    expect(syncBanners(summary({ issues: 2 }), NOW)).toEqual([{
      kind: 'issue', title: '有 2 則需要處理', detail: null, extra: null, note: null, actions: [view],
    }])
  })

  it('卡住、待送、已同步不出橫幅', () => {
    for (const kind of ['stuck', 'q', 'ok']) expect(syncBanners(combine([kind]), NOW), kind).toEqual([])
  })

  it('待送或卡住、最早一筆超過 7 天才出「有待送放超過 7 天」；恰好 7 天不出，多 1 毫秒才出', () => {
    const exactly = NOW - SEVEN_DAYS_MS
    for (const kind of ['q', 'stuck']) {
      expect(syncBanners({ ...combine([kind]), oldestCreatedAt: exactly }, NOW), kind).toEqual([])
      const [banner] = syncBanners({ ...combine([kind]), oldestCreatedAt: exactly - 1 }, NOW)
      expect(banner, kind).toMatchObject({ kind: 'old', title: '有待送放超過 7 天', actions: [view] })
      expect(banner.detail).toBe(`最早一筆是 ${formatMonthDay(exactly - 1)} 建立的`)
    }
  })

  it('指示是其他種時，超過 7 天也只出那一種對應的那一條', () => {
    const old = NOW - SEVEN_DAYS_MS - 1
    for (const kind of ['offline', 'login', 'pause', 'issue']) {
      expect(syncBanners({ ...combine([kind, 'q']), oldestCreatedAt: old }, NOW).map(banner => banner.kind), kind).toEqual([kind])
    }
  })

  it('任何輸入最多回一條，而且是頁首那一種指示對應的那一條', () => {
    const bannerOf = { offline: 'offline', login: 'login', pause: 'pause', issue: 'issue' }
    for (const oldestCreatedAt of [null, NOW - SEVEN_DAYS_MS - 1]) {
      for (const kinds of allCombinations(PRIORITY)) {
        const input = { ...combine(kinds), oldestCreatedAt }
        const banners = syncBanners(input, NOW)
        expect(banners.length, kinds.join('＋')).toBeLessThanOrEqual(1)
        const kind = syncKind(input)
        const expected = bannerOf[kind] ?? (oldestCreatedAt !== null && (kind === 'q' || kind === 'stuck') ? 'old' : undefined)
        expect(banners.map(banner => banner.kind), kinds.join('＋')).toEqual(expected ? [expected] : [])
      }
    }
  })

  it('日期照月/日寫，不補零', () => {
    expect(formatMonthDay(new Date(2026, 10, 7, 23, 59).getTime())).toBe('11/7')
    expect(formatMonthDay(new Date(2027, 0, 15, 0, 0).getTime())).toBe('1/15')
  })
})

describe('離線時「重新登入」停用', () => {
  it('摘要是離線時，登入到期那一條的按鈕停用，並帶「連線後可以重新登入」', () => {
    const banner = bannerContent('login', summary({ offline: true, login: true, q: 2 }), NOW)
    expect(banner.actions).toEqual([{ id: 'relogin', label: '重新登入', disabled: true }])
    expect(banner.note).toBe('連線後可以重新登入')
  })

  it('沒有離線時按鈕可以按，也不帶那一句', () => {
    const banner = bannerContent('login', summary({ login: true, q: 2 }), NOW)
    expect(banner.actions).toEqual([{ id: 'relogin', label: '重新登入', disabled: false }])
    expect(banner.note).toBeNull()
  })
})
