export const DATA_CHANGED_CHANNEL = 'ppt-revamp-data-changed'

export function connectDataChanges(store, openChannel, fallback) {
  let channel
  try {
    channel = openChannel?.(DATA_CHANGED_CHANNEL)
  } catch {
    // 廣播不可用時仍可用本機儲存事件請其他分頁重讀。
  }
  let receiving = false
  function receive() {
    receiving = true
    try {
      store.notifyDataChanged()
    } finally {
      receiving = false
    }
  }
  channel?.addEventListener('message', event => {
    if (event.data === null) receive()
  })
  fallback?.subscribe(receive)
  function publish() {
    try {
      if (channel) {
        channel.postMessage(null)
        return true
      }
    } catch {
      // 頻道可能在頁面恢復時已失效。
    }
    return fallback?.publish() ?? false
  }
  store.subscribeDataChanged(() => {
    if (!receiving) publish()
  })
  return publish
}

const NOT_SENT = new Set(['invalid_path', 'invalid_request', 'invalid_url', 'relay_pass_failed'])

export function observeConnection(result, update) {
  if (result.kind === 'http') update(true)
  if ((result.kind === 'lost' && !NOT_SENT.has(result.reason)) ||
      (result.kind === 'gas_error' && result.code === 'UPSTREAM_UNREACHABLE')) update(false)
}

export function createForegroundPolling({ clock, visibility, interval, canRead, requestRead, onReturn }) {
  if (!Number.isSafeInteger(interval) || interval <= 0 || interval > 2147483647) {
    throw new RangeError('定時重讀間隔須為計時器可接受的正整數毫秒')
  }

  const isVisible = () => !visibility || (visibility.visibilityState === 'visible' && !visibility.hidden)
  let visible = isVisible()
  let timer

  function update() {
    if (!visible || !canRead()) {
      if (timer !== undefined) clock.clearTimeout(timer)
      timer = undefined
    } else if (timer === undefined) {
      timer = clock.setTimeout(() => {
        timer = undefined
        if (isVisible() && canRead()) requestRead()
        visible = isVisible()
        update()
      }, interval)
    }
  }

  function start() {
    visibility?.addEventListener('visibilitychange', () => {
      const returning = !visible && isVisible()
      visible = isVisible()
      if (returning) {
        if (onReturn) onReturn()
        else if (canRead()) requestRead()
      }
      update()
    })
  }

  return { start, update }
}

export function connectOnlineEvents(events, { onOnline, onOffline }) {
  events?.addEventListener('online', onOnline)
  events?.addEventListener('offline', onOffline)
  if (events?.navigator?.onLine === false) onOffline()
}
