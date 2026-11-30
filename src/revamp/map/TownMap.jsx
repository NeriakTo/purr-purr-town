import { useCallback, useEffect, useState } from 'react'
import { openFunction } from '../app/function-entry.js'
import MapArtwork from './MapArtwork.jsx'
import MapDecoration from './MapDecoration.jsx'
import { islandBackdrop } from './map-decoration.js'
import { mapArtworkUrl, readMapArtwork } from './map-artwork.js'
import { BUILDING_POSITIONS, illustratedEntry, MAP_FUNCTIONS, PLAZA_POSITION, positionStyle } from './map-layout.js'

function openFrom(code) {
  return event => openFunction(code, { returnFocus: event.currentTarget })
}

function IllustratedArtwork({ src, entry, load }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let current = true
    load(src).then(image => {
      if (current && image?.naturalWidth) setReady(true)
    })
    return () => { current = false }
  }, [src, load])

  if (!ready) return null
  return (
    <span className={`ppt-town-illustrated-art ${entry.shadow ? 'ppt-town-building-art' : 'ppt-town-plaza-art'}`} style={entry.artwork} aria-hidden="true">
      {entry.shadow && (
        <>
          <span className="ppt-town-shadow ppt-town-shadow--cast" aria-hidden="true" style={entry.shadow} />
          <span className="ppt-town-shadow ppt-town-shadow--contact" aria-hidden="true" />
        </>
      )}
      <img className="ppt-town-art-image" alt="" aria-hidden="true" src={src} />
    </span>
  )
}

export default function TownMap({ loadDecoration }) {
  const liveIsland = typeof __PPT_TEST_HOOKS__ !== 'undefined' && __PPT_TEST_HOOKS__
    ? window.__pptTest.mapPage.liveIsland()
    : undefined
  const [artwork, setArtwork] = useState(null)
  const [showLiveFallback, setShowLiveFallback] = useState(false)

  const attachArea = useCallback(node => {
    const browser = node.ownerDocument.defaultView
    const highDensity = browser.matchMedia('(min-resolution: 1.5dppx)')
    const updateArtwork = () => {
      const sizes = liveIsland ? liveIsland.readArtwork(node) : readMapArtwork(node)
      const density = highDensity.matches ? 2 : 1
      const backdrop = sizes && islandBackdrop(node)
      const { width, height } = node.getBoundingClientRect()
      const innerFrame = [width - 2 * node.clientLeft, height - 2 * node.clientTop]
      setArtwork(previous => previous?.sizes === sizes && previous?.density === density && previous?.backdrop === backdrop
        && previous?.innerFrame[0] === innerFrame[0] && previous.innerFrame[1] === innerFrame[1]
        ? previous : { sizes, density, backdrop, innerFrame })
    }
    updateArtwork()
    const observer = new browser.ResizeObserver(updateArtwork)
    observer.observe(node)
    observer.observe(node.closest('.ppt-shell'))
    browser.addEventListener('resize', updateArtwork)
    highDensity.addEventListener('change', updateArtwork)
    const stopIsland = liveIsland?.watch(node, setShowLiveFallback)
    return () => {
      stopIsland?.()
      observer.disconnect()
      browser.removeEventListener('resize', updateArtwork)
      highDensity.removeEventListener('change', updateArtwork)
    }
  }, [liveIsland])

  const backdrop = (!liveIsland || showLiveFallback) && artwork?.backdrop
  const layout = !liveIsland && artwork?.sizes
  const geometry = code => layout ? illustratedEntry(layout, code, artwork.density, artwork.innerFrame) : undefined

  function renderArtwork(code, entry) {
    if (!artwork?.sizes) return null
    const src = mapArtworkUrl(code, artwork.density)
    if (entry) return <IllustratedArtwork key={src} src={src} entry={entry} load={loadDecoration} />
    const size = artwork?.sizes?.[code]
    if (!size) return null
    return <MapArtwork key={src} src={src} size={size} plaza={code === 'plaza'} />
  }

  const plaza = geometry('plaza')
  return (
    <div className="ppt-map-sheet ppt-map-mapcard">
      <div ref={attachArea} className={liveIsland ? 'ppt-map-area' : 'ppt-map-area ppt-map-area--illustrated'} data-ppt-map-area="">
        {backdrop && <MapDecoration key={backdrop} src={backdrop} className="ppt-map-backdrop" load={loadDecoration} />}
        {MAP_FUNCTIONS.map(({ code, name }) => {
          const entry = geometry(code)
          return (
            <button
              key={code}
              type="button"
              className="ppt-map-building"
              data-ppt-function={code}
              style={entry?.button ?? positionStyle(BUILDING_POSITIONS[code])}
              onClick={openFrom(code)}
            >
              {renderArtwork(code, entry)}
              <span className="ppt-map-nameplate" style={entry?.nameplate}>{name}</span>
            </button>
          )
        })}
        <button type="button" className="ppt-map-plaza" style={plaza?.button ?? positionStyle(PLAZA_POSITION)} onClick={openFrom('enter-town')}>
          {renderArtwork('plaza', plaza)}
          <span className="ppt-map-plaza__name" style={plaza?.nameplate}>進入小鎮</span>
        </button>
      </div>
    </div>
  )
}
