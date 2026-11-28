import { useId } from 'react'
import { openFunction } from '../app/function-entry.js'
import Icon from '../ui/Icon.jsx'
import { FUNCTION_ICONS } from './map-icons.js'
import { MAP_FUNCTIONS } from './map-layout.js'

// 右側（窄的時候是整欄）的功能清單：九列，每列是立體小圖加功能名稱，整列可點。
// 和地圖上的入口接到同一個目的地：openFunction(代號, { returnFocus: 按的那一列 })。
export default function FunctionList() {
  const titleId = useId()
  return (
    <section className="ppt-map-sheet ppt-map-list" aria-labelledby={titleId}>
      <h2 id={titleId} className="ppt-map-list__title">功能</h2>
      {MAP_FUNCTIONS.map(({ code, name }) => (
        <button
          key={code}
          type="button"
          className="ppt-map-list__row"
          data-ppt-map-list-function={code}
          onClick={event => openFunction(code, { returnFocus: event.currentTarget })}
        >
          <Icon {...FUNCTION_ICONS[code]} />
          {name}
        </button>
      ))}
    </section>
  )
}
