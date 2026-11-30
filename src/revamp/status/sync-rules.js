// 由同步摘要決定頁首指示與最上方橫幅（純函式）。字照線框圖 1-共用.js 的同步狀態一節。

// 頁首指示一次只顯示一種；同時成立時照這個先後。
export const SYNC_KINDS = Object.freeze(['offline', 'login', 'pause', 'stuck', 'issue', 'q', 'ok'])

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

const INDICATOR = Object.freeze({
  offline: { glyph: '⊘', label: () => '離線' },
  login: { glyph: '!', label: () => '請登入' },
  pause: { glyph: '!', label: () => '同步暫停' },
  stuck: { glyph: '!', label: summary => `卡住 ${summary.stuck}` },
  issue: { glyph: '!', label: summary => `要處理 ${summary.issues}` },
  q: { glyph: '⇡', label: summary => `待送 ${summary.q}` },
  ok: { glyph: '✓', label: () => '已同步' },
})

const CONDITIONS = Object.freeze({
  offline: summary => summary.offline,
  login: summary => summary.login,
  pause: summary => summary.pause,
  stuck: summary => summary.stuck > 0,
  issue: summary => summary.issues > 0,
  q: summary => summary.q > 0,
  ok: () => true,
})

export function syncKind(summary) {
  return SYNC_KINDS.find(kind => CONDITIONS[kind](summary))
}

export function syncIndicator(summary) {
  const kind = syncKind(summary)
  return { kind, glyph: INDICATOR[kind].glyph, label: INDICATOR[kind].label(summary) }
}

export function waitingConnection(summary) {
  return summary?.offline && summary.q > 0 ? `${summary.q} 筆等連線` : null
}

export function deliveryBanner(summary, issue) {
  if (summary?.login && !summary.offline) {
    return { kind: 'login', title: '登入已到期', actions: [{ id: 'relogin', label: '重新登入' }] }
  }
  if (issue) return { kind: 'issue', title: '送出有異常', actions: [{ id: 'details', label: '查看詳情' }] }
  return null
}

export function formatMonthDay(ms) {
  const date = new Date(ms)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

const VIEW = Object.freeze({ id: 'view', label: '查看' })

// 某一條橫幅的內容。kind 是 offline、login、pause、issue、old 之一。
// 「重新登入」離線時停用並寫「連線後可以重新登入」：照先後，離線時不會選到登入到期那一條，
// 但之後的面板會直接拿這裡的內容，所以規則放在這一層。
export function bannerContent(kind, summary) {
  const base = { kind, detail: null, extra: null, note: null, actions: [] }
  switch (kind) {
    case 'offline':
      return {
        ...base, title: '離線中', detail: `資料已存在這台裝置，待送 ${summary.q} 筆，連線後自動送出`,
        extra: summary.login ? '恢復連線後要重新登入' : null,
      }
    case 'login':
      return {
        ...base, title: '登入已到期', detail: `待送 ${summary.q} 筆都還在這台裝置，重新登入後自動送出`,
        note: summary.offline ? '連線後可以重新登入' : null,
        actions: [{ id: 'relogin', label: '重新登入', disabled: summary.offline }],
      }
    case 'pause':
      return { ...base, title: '同步暫停', detail: `伺服器連續出錯，後面 ${summary.wait} 筆在等`, actions: [{ ...VIEW, disabled: false }] }
    case 'issue':
      return { ...base, title: `有 ${summary.issues} 則需要處理`, actions: [{ ...VIEW, disabled: false }] }
    case 'old':
      return {
        ...base, title: '有待送放超過 7 天', detail: `最早一筆是 ${formatMonthDay(summary.oldestCreatedAt)} 建立的`,
        actions: [{ ...VIEW, disabled: false }],
      }
    default:
      throw new TypeError(`沒有這種橫幅：${kind}`)
  }
}

function isOld(summary, now) {
  return summary.oldestCreatedAt !== null && now - summary.oldestCreatedAt > SEVEN_DAYS_MS
}

// 每個成立的條件各對應一條，依頁首先後排列。
function bannerCandidates(summary, now) {
  return [
    summary.offline && 'offline',
    summary.login && 'login',
    summary.pause && 'pause',
    summary.issues > 0 && 'issue',
    isOld(summary, now) && 'old',
  ].filter(Boolean)
}

// 頁首指示對應的那一條：卡住、待送只在最早一筆超過 7 天時出「有待送放超過 7 天」；已同步不出。
const BANNER_FOR_KIND = Object.freeze({
  offline: 'offline', login: 'login', pause: 'pause', issue: 'issue', stuck: 'old', q: 'old', ok: null,
})

// 回傳要出的橫幅（陣列）。一次只出頁首那一種指示對應的那一條，所以最多一條。
export function syncBanners(summary, now) {
  const allowed = BANNER_FOR_KIND[syncKind(summary)]
  return bannerCandidates(summary, now)
    .filter(kind => kind === allowed)
    .map(kind => bannerContent(kind, summary))
}
