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
      const style = getComputedStyle(element)
      // 基準可點範圍（12/8 晚修訂）：有實際間距限制時仍須用完可用空間。
      function required(size, start, end, borderStart, borderEnd) {
        const first = parseFloat(style.getPropertyValue('--ppt-hit-' + start))
        const last = parseFloat(style.getPropertyValue('--ppt-hit-' + end))
        if (Number.isNaN(first) && Number.isNaN(last)) return 44
        const inner = size - parseFloat(style[borderStart]) - parseFloat(style[borderEnd])
        const desired = Math.max(0, (44 - inner) / 2)
        const allowed = cap => Number.isNaN(cap) ? desired : Math.min(cap, desired)
        return Math.max(28, Math.min(44, Math.max(size, inner + allowed(first) + allowed(last))))
      }
      return Math.max(box.width, displayed ? parseFloat(after.width) || 0 : 0) + 0.02 <
          required(box.width, 'start', 'end', 'borderLeftWidth', 'borderRightWidth') ||
        Math.max(box.height, displayed ? parseFloat(after.height) || 0 : 0) + 0.02 <
          required(box.height, 'top', 'bottom', 'borderTopWidth', 'borderBottomWidth')
    })
    .map(element => element.innerText || element.getAttribute('aria-label'))
}

// 基準可點範圍（12/8 晚修訂）。由 Playwright 在瀏覽器中執行。
export function inspectHitAreas() {
  const selector = 'button, [role="button"], label.ppt-look-check, input, select, textarea, a[href], summary, .ppt-plaza-fold'
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom })
  const intersection = (a, b) => rect(
    Math.max(a.left, b.left), Math.max(a.top, b.top), Math.min(a.right, b.right), Math.min(a.bottom, b.bottom),
  )
  const hasArea = box => box.right - box.left > 0.02 && box.bottom - box.top > 0.02
  const contains = (a, b) => b.left >= a.left - 0.02 && b.top >= a.top - 0.02 &&
    b.right <= a.right + 0.02 && b.bottom <= a.bottom + 0.02
  const px = (value, base = 0) => (parseFloat(value) || 0) * (value.endsWith('%') ? base / 100 : 1)
  const ancestors = element => {
    const chain = []
    for (let parent = element.parentElement; parent; parent = parent.parentElement) chain.push(parent)
    return chain
  }
  const viewport = rect(0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight)
  const styleOf = element => getComputedStyle(element)
  const transparent = color => color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color)
  const isSurface = element => {
    const style = styleOf(element)
    if (element.matches('[role="dialog"]')) return true
    if (!element.getClientRects().length) return false
    return !transparent(style.backgroundColor) || style.backgroundImage !== 'none' || style.boxShadow !== 'none' ||
      ['Top', 'Right', 'Bottom', 'Left'].some(side =>
        px(style['border' + side + 'Width']) > 0 && !transparent(style['border' + side + 'Color']))
  }
  const label = (element, includeText = true) => {
    const name = element.getAttribute('aria-label') || element.getAttribute('title') ||
      (includeText ? element.labels?.[0]?.textContent || element.textContent || element.getAttribute('placeholder') : '') || ''
    const tag = element.localName + (typeof element.className === 'string' ? '.' + element.className.trim().split(/\s+/).filter(Boolean).join('.') : '')
    return [name.replace(/\s+/g, ' ').trim().slice(0, 80), tag.replace(/\.$/, '')].filter(Boolean).join(' ')
  }
  const clipTo = (bounds, node) => {
    if (!node.getClientRects().length) return bounds
    const { overflowX, overflowY } = styleOf(node)
    const box = node.getBoundingClientRect()
    return intersection(bounds, rect(
      overflowX === 'visible' ? -Infinity : box.left, overflowY === 'visible' ? -Infinity : box.top,
      overflowX === 'visible' ? Infinity : box.right, overflowY === 'visible' ? Infinity : box.bottom,
    ))
  }

  function pseudoRect(element, body, chain) {
    const style = getComputedStyle(element, '::after')
    if (['none', 'normal'].includes(style.content) || style.display === 'none' ||
        style.visibility !== 'visible' || style.pointerEvents === 'none' || style.position !== 'absolute') return null
    const owner = [element, ...chain].find(node => {
      const parent = styleOf(node)
      return parent.position !== 'static' || parent.transform !== 'none' || parent.containerType !== 'normal'
    })
    const box = owner?.getBoundingClientRect() ?? viewport
    const parent = owner ? styleOf(owner) : null
    const leftBorder = parent ? px(parent.borderLeftWidth) : 0
    const topBorder = parent ? px(parent.borderTopWidth) : 0
    const innerWidth = (owner ? box.width : viewport.right) - leftBorder - (parent ? px(parent.borderRightWidth) : 0)
    const innerHeight = (owner ? box.height : viewport.bottom) - topBorder - (parent ? px(parent.borderBottomWidth) : 0)
    const width = px(style.width, innerWidth)
    const height = px(style.height, innerHeight)
    if (!width || !height) return null
    const x = style.left === 'auto'
      ? (style.right === 'auto' ? body.left - box.left - leftBorder : innerWidth - px(style.right, innerWidth) - width)
      : px(style.left, innerWidth)
    const y = style.top === 'auto'
      ? (style.bottom === 'auto' ? body.top - box.top - topBorder : innerHeight - px(style.bottom, innerHeight) - height)
      : px(style.top, innerHeight)
    const matrix = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform)
    const left = box.left + leftBorder + x + matrix.e + px(style.marginLeft)
    const top = box.top + topBorder + y + matrix.f + px(style.marginTop)
    return rect(left, top, left + width, top + height)
  }

  function visibleAt(element, box) {
    if (!hasArea(box)) return false
    // 原本的本體即使被其他控制項的透明偽元素蓋住，也仍算看得見。
    for (const y of [0.12, 0.5, 0.88]) {
      for (const x of [0.12, 0.5, 0.88]) {
        const stack = document.elementsFromPoint(
          box.left + (box.right - box.left) * x, box.top + (box.bottom - box.top) * y,
        )
        for (const layer of stack) {
          if (layer === element || element.contains(layer)) return true
          if (layer.contains(element)) continue
          const paint = layer.getBoundingClientRect()
          const pointX = box.left + (box.right - box.left) * x
          const pointY = box.top + (box.bottom - box.top) * y
          if (pointX >= paint.left && pointX <= paint.right && pointY >= paint.top && pointY <= paint.bottom &&
              !transparent(styleOf(layer).backgroundColor)) break
        }
      }
    }
    return false
  }

  const controls = [...document.querySelectorAll(selector)].flatMap(element => {
    const style = styleOf(element)
    if (element.closest(':disabled, [aria-disabled="true"], [inert], [hidden]') ||
        style.visibility !== 'visible' || style.pointerEvents === 'none' ||
        style.clipPath !== 'none' || !element.getClientRects().length) return []
    const body = element.getBoundingClientRect()
    const chain = ancestors(element)
    const clip = chain.reduce(clipTo, viewport)
    if (!visibleAt(element, intersection(body, clip))) return []
    const after = pseudoRect(element, body, chain)
    const container = chain.find(isSurface)
    const overlay = chain.find(node => isSurface(node) && ['absolute', 'fixed', 'sticky'].includes(styleOf(node).position))
    // 卡片與視窗內的捲動區會裁掉超出捲動框的部分。
    const ownClip = chain.slice(0, chain.indexOf(container) + 1).reduce(clipTo, rect(-Infinity, -Infinity, Infinity, Infinity))
    return [{ element, body, after, clip, ownClip, container, overlay, name: label(element) }]
  })

  const overlap = []
  const outside = []
  for (const [index, a] of controls.entries()) {
    const container = a.container?.getBoundingClientRect()
    if (container && [a.body, a.after].filter(Boolean).some(box => !contains(container, intersection(box, a.ownClip)))) {
      outside.push({ element: a.name, other: label(a.container, false) })
    }
    for (const b of controls.slice(index + 1)) {
      if (a.element.contains(b.element) || b.element.contains(a.element)) continue
      if ([a.body, a.after].filter(Boolean).some(first =>
        [b.body, b.after].filter(Boolean).some(second => {
          const shared = intersection(intersection(first, second), intersection(a.clip, b.clip))
          // 同一平面的延伸區可以擋住對方的命中，但遮蔽背景的浮層不是同一平面。
          return hasArea(shared) && (a.overlay === b.overlay ||
            (visibleAt(a.element, shared) && visibleAt(b.element, shared)))
        }))) overlap.push({ element: a.name, other: b.name })
    }
  }
  return { overlap, outside, controls: controls.map(({ name, body, after }) => ({ name, body: body.toJSON(), after })) }
}
