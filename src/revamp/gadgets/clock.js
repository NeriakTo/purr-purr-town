export const DEFAULT_DURATION = 180
export const PRESET_MINUTES = [1, 3, 5, 10]

export function customSeconds(minutes, seconds) {
  // 沿用舊站：min/max 是輸入提示，套用看解析後的總秒數。
  return (parseInt(minutes, 10) || 0) * 60 + (parseInt(seconds, 10) || 0)
}

export function secondsUntil(deadline, now = Date.now()) {
  return Math.max(0, Math.ceil((deadline - now) / 1000))
}

export function formatCountdown(seconds) {
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0')
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

// 恢復前景時直接取牆鐘值，不補跑錯過的計時回呼。
export function watchCountdown(deadline, { onTick, onExpire, view = window, doc = document }) {
  let timer
  let active = true

  function stop() {
    active = false
    clearTimeout(timer)
    view.removeEventListener('focus', update)
    view.removeEventListener('pageshow', update)
    doc.removeEventListener('visibilitychange', update)
  }

  function update() {
    if (!active) return
    clearTimeout(timer)
    const now = Date.now()
    const seconds = secondsUntil(deadline, now)
    onTick(seconds)
    if (seconds === 0) {
      stop()
      onExpire()
      return
    }
    timer = setTimeout(update, deadline - now - (seconds - 1) * 1000)
  }

  view.addEventListener('focus', update)
  view.addEventListener('pageshow', update)
  doc.addEventListener('visibilitychange', update)
  update()
  return stop
}
