// V01 的 HTML 入口決定地形整平、步道端點和樹木避讓。固定圖片尺寸以 CSS px 傳入。
export function readIslandLayout(area, artwork = {}) {
  if (!area.isConnected) return null
  const { defaultView } = area.ownerDocument
  const style = defaultView.getComputedStyle(area)
  if (style.visibility !== 'visible') return null

  const bounds = area.getBoundingClientRect()
  const left = parseFloat(style.borderLeftWidth)
  const right = parseFloat(style.borderRightWidth)
  const top = parseFloat(style.borderTopWidth)
  const bottom = parseFloat(style.borderBottomWidth)
  const width = bounds.width - left - right
  const height = bounds.height - top - bottom
  if (!(width > 0 && height > 0)) return null

  const x = bounds.left + left
  const y = bounds.top + top
  function entry(button, code) {
    const rect = button.getBoundingClientRect()
    const border = parseFloat(defaultView.getComputedStyle(button).borderBottomWidth)
    return {
      u0: (rect.left - x) / width,
      u1: (rect.right - x) / width,
      v0: (rect.top - y) / height,
      v1: (rect.bottom - y) / height,
      footV: (rect.bottom - border - y) / height,
      imageWidth: artwork[code]?.[0] || 0,
    }
  }
  const buildings = [...area.querySelectorAll('.ppt-map-building')].map(button => entry(button, button.dataset.pptFunction))
  const plaza = entry(area.querySelector('.ppt-map-plaza'), 'plaza')
  const key = [...buildings, plaza].map(item => [
    item.u0, item.u1, item.v0, item.v1, item.footV,
  ].map(value => value.toFixed(6)).concat(item.imageWidth).join(',')).join(';')
  return { width, height, buildings, plaza, key }
}
