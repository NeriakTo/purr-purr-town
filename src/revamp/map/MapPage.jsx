import { useCallback, useState } from 'react'
import EntryToggle from './EntryToggle.jsx'
import FunctionList from './FunctionList.jsx'
import MapDecoration from './MapDecoration.jsx'
import { bandBackdrop, createDecorationLoader } from './map-decoration.js'
import TownMap from './TownMap.jsx'
import './map-page.css'

export default function MapPage() {
  const [load] = useState(createDecorationLoader)
  const [band, setBand] = useState(null)

  const attachBand = useCallback(node => {
    const doc = node.ownerDocument
    const browser = doc.defaultView
    const shell = node.closest('.ppt-shell')
    const list = node.parentElement.querySelector('.ppt-map-list')
    const density = browser.matchMedia('(min-resolution: 1.5dppx)')
    let focusedEntry

    const trackFocus = event => {
      focusedEntry = event.target.closest?.('.ppt-map-area button')
      if (focusedEntry) {
        // 快速回寬再縮窄可能合成一次 ResizeObserver 更新，重新觀察以取得當下的資格。
        resize.unobserve(node)
        resize.observe(node)
      }
    }
    const clearFocus = event => {
      // display:none 可能比尺寸觀察器更早讓瀏覽器清掉焦點。
      if (focusedEntry === event.target && event.target.getClientRects().length) focusedEntry = null
    }

    function refresh() {
      const narrow = node.getClientRects().length > 0
      setBand(narrow ? bandBackdrop(density.matches) : null)
      if (!narrow || !focusedEntry || focusedEntry.getClientRects().length) return
      const entry = focusedEntry
      focusedEntry = null
      if (shell.inert || (doc.activeElement !== entry && doc.activeElement !== doc.body)) return
      const code = entry.dataset.pptFunction
      const target = code
        ? [...list.querySelectorAll('[data-ppt-map-list-function]')].find(row => row.dataset.pptMapListFunction === code)
        : shell.querySelector('.ppt-map-topbar__actions .ppt-band-button--primary')
      target?.focus()
    }

    const resize = new browser.ResizeObserver(refresh)
    resize.observe(node)
    density.addEventListener('change', refresh)
    doc.addEventListener('focusin', trackFocus)
    doc.addEventListener('focusout', clearFocus)
    refresh()
    return () => {
      resize.disconnect()
      density.removeEventListener('change', refresh)
      doc.removeEventListener('focusin', trackFocus)
      doc.removeEventListener('focusout', clearFocus)
    }
  }, [])

  return (
    <div className="ppt-map-page">
      <div className="ppt-map-body">
        <div ref={attachBand} className="ppt-map-deco" data-ppt-map-deco="" aria-hidden="true">
          {band && <MapDecoration key={band} src={band} className="ppt-map-band-image" load={load} />}
        </div>
        <TownMap loadDecoration={load} />
        <FunctionList />
      </div>
      <EntryToggle />
    </div>
  )
}
