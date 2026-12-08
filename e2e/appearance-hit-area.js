export function controlHitArea(element) {
  const box = element.getBoundingClientRect()
  const after = getComputedStyle(element, '::after')
  const displayed = after.content !== 'none' && after.content !== 'normal' && after.display !== 'none'
  return {
    width: Math.max(box.width, displayed ? parseFloat(after.width) || 0 : 0),
    height: Math.max(box.height, displayed ? parseFloat(after.height) || 0 : 0),
  }
}

// 這個函式會序列化進瀏覽器執行。
export function undersizedControls(controls) {
  return controls.filter(element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible')
    .filter(element => {
      const box = (element.matches('input') ? element.closest('label') ?? element : element).getBoundingClientRect()
      const after = getComputedStyle(element, '::after')
      const displayed = after.content !== 'none' && after.content !== 'normal' && after.display !== 'none'
      return Math.max(box.width, displayed ? parseFloat(after.width) || 0 : 0) < 44 ||
        Math.max(box.height, displayed ? parseFloat(after.height) || 0 : 0) < 44
    })
    .map(element => element.innerText || element.getAttribute('aria-label'))
}
