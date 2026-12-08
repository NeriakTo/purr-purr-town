const controlSelector = 'button, input, select, textarea, summary, a[href], [role="button"]'

function distanceFromBox(element, x, y) {
  const box = element.getBoundingClientRect()
  return Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom))
}

// 命中延伸區時，讓同一層中距離外框最近的控制項優先。
export function preferClosestControl(event) {
  if (!event.isTrusted || !event.detail) return
  const pressed = event.target.closest('button')
  const { clientX: x, clientY: y } = event
  if (!pressed || getComputedStyle(pressed, '::after').content !== '""') return
  let distance = distanceFromBox(pressed, x, y)
  if (!distance) return

  const dialog = pressed.closest('[role="dialog"], [role="alertdialog"]')
  let closest = pressed
  for (const element of document.elementsFromPoint(x, y)) {
    if (element !== pressed && element.contains(pressed)) break
    if (element.closest('[role="dialog"], [role="alertdialog"]') !== dialog) break
    const control = element.closest(controlSelector)
    if (!control || control === pressed || control.matches(':disabled, [aria-disabled="true"]')) continue
    const candidateDistance = distanceFromBox(control, x, y)
    if (candidateDistance < distance) {
      closest = control
      distance = candidateDistance
    }
    if (distance === 0) break
  }
  if (closest === pressed) return
  event.preventDefault()
  event.stopImmediatePropagation()
  closest.focus({ preventScroll: true })
  closest.click()
}
