import { useCallback, useState } from 'react'
import { openFunction } from '../app/function-entry.js'
import { readIslandLayout } from './island-layout.js'
import { watchIsland } from './island-lifecycle.js'
import MapArtwork from './MapArtwork.jsx'
import MapDecoration from './MapDecoration.jsx'
import { islandBackdrop } from './map-decoration.js'
import { mapArtworkUrl, readMapArtwork } from './map-artwork.js'
import { BUILDING_POSITIONS, MAP_FUNCTIONS, PLAZA_POSITION, positionStyle } from './map-layout.js'

function openFrom(code) {
  return event => openFunction(code, { returnFocus: event.currentTarget })
}

export default function TownMap({ loadDecoration }) {
  const [artwork, setArtwork] = useState(null)
  const [backdrop, setBackdrop] = useState(null)

  const attachArea = useCallback(node => {
    const browser = node.ownerDocument.defaultView
    const highDensity = browser.matchMedia('(min-resolution: 1.5dppx)')
    const updateArtwork = () => {
      const sizes = readMapArtwork(node)
      const density = highDensity.matches ? 2 : 1
      setArtwork(previous => previous?.sizes === sizes && previous?.density === density ? previous : { sizes, density })
    }
    updateArtwork()
    const observer = new browser.ResizeObserver(updateArtwork)
    observer.observe(node)
    browser.addEventListener('resize', updateArtwork)
    highDensity.addEventListener('change', updateArtwork)
    const stopIsland = watchIsland(node, {
      load: () => import('./island-scene.js'),
      readLayout: target => readIslandLayout(target, readMapArtwork(target)),
      onFallback: active => setBackdrop(active ? islandBackdrop(node) : null),
    })
    return () => {
      stopIsland()
      observer.disconnect()
      browser.removeEventListener('resize', updateArtwork)
      highDensity.removeEventListener('change', updateArtwork)
    }
  }, [])

  function renderArtwork(code) {
    const size = artwork?.sizes?.[code]
    if (!size) return null
    const src = mapArtworkUrl(code, artwork.density)
    return <MapArtwork key={src} src={src} size={size} plaza={code === 'plaza'} />
  }

  return (
    <div className="ppt-map-sheet ppt-map-mapcard">
      <div ref={attachArea} className="ppt-map-area" data-ppt-map-area="">
        {backdrop && <MapDecoration key={backdrop} src={backdrop} className="ppt-map-backdrop" load={loadDecoration} />}
        {MAP_FUNCTIONS.map(({ code, name }) => (
          <button
            key={code}
            type="button"
            className="ppt-map-building"
            data-ppt-function={code}
            style={positionStyle(BUILDING_POSITIONS[code])}
            onClick={openFrom(code)}
          >
            {renderArtwork(code)}
            <span className="ppt-map-nameplate">{name}</span>
          </button>
        ))}
        <button type="button" className="ppt-map-plaza" style={positionStyle(PLAZA_POSITION)} onClick={openFrom('enter-town')}>
          {renderArtwork('plaza')}
          <span className="ppt-map-plaza__name">進入小鎮</span>
        </button>
      </div>
    </div>
  )
}
