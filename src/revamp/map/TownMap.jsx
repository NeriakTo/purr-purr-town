import { openFunction } from '../app/functions.js'
import { BUILDING_POSITIONS, MAP_FUNCTIONS, PLAZA_POSITION, positionStyle } from './map-layout.js'

// 地圖卡：海色底的地圖區，上面九顆有名牌的按鈕與中央廣場。可點的都是網頁按鈕，
// 之後的即時 3D 小島、建築圖、淡影疊在這一層下面或按鈕裡面，載不到時就是現在這個樣子。
// 每顆按鈕和清單、頂列一樣呼叫 openFunction(代號, { returnFocus: 按的那一顆 })；廣場等同「進入小鎮」。
// 地圖區、按鈕、名牌、廣場都不設 z-index、opacity、filter、transform 這類會自成圖層的樣式（之後的淡影靠相乘疊色）。
function openFrom(code) {
  return event => openFunction(code, { returnFocus: event.currentTarget })
}

export default function TownMap() {
  return (
    <div className="ppt-map-sheet ppt-map-mapcard">
      <div className="ppt-map-area" data-ppt-map-area="">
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
