import { useLayoutEffect, useRef } from 'react'
import { openFunction } from '../app/functions.js'
import { readIslandLayout } from './island-layout.js'
import { watchIsland } from './island-lifecycle.js'
import { BUILDING_POSITIONS, MAP_FUNCTIONS, PLAZA_POSITION, positionStyle } from './map-layout.js'

// 地圖卡：即時小島鋪在海色底和按鈕之間。建築圖與淡影會擺在按鈕裡。
// 每顆按鈕和清單、頂列一樣呼叫 openFunction(代號, { returnFocus: 按的那一顆 })；廣場等同「進入小鎮」。
// 地圖區、按鈕、名牌、廣場都不設 z-index、opacity、filter、transform 這類會自成圖層的樣式（之後的淡影靠相乘疊色）。
function openFrom(code) {
  return event => openFunction(code, { returnFocus: event.currentTarget })
}

export default function TownMap() {
  const area = useRef(null)
  useLayoutEffect(() => watchIsland(area.current, {
    load: () => import('./island-scene.js'),
    readLayout: readIslandLayout,
  }), [])

  return (
    <div className="ppt-map-sheet ppt-map-mapcard">
      <div ref={area} className="ppt-map-area" data-ppt-map-area="">
        {MAP_FUNCTIONS.map(({ code, name }) => (
          <button
            key={code}
            type="button"
            className="ppt-map-building"
            data-ppt-function={code}
            style={positionStyle(BUILDING_POSITIONS[code])}
            onClick={openFrom(code)}
          >
            <span className="ppt-map-nameplate">{name}</span>
          </button>
        ))}
        <button type="button" className="ppt-map-plaza" style={positionStyle(PLAZA_POSITION)} onClick={openFrom('enter-town')}>
          <span className="ppt-map-plaza__name">進入小鎮</span>
        </button>
      </div>
    </div>
  )
}
