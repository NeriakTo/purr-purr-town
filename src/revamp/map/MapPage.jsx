import EntryToggle from './EntryToggle.jsx'
import FunctionList from './FunctionList.jsx'
import TownMap from './TownMap.jsx'
import './map-page.css'

// 小鎮地圖頁頂列以下的內容：左邊地圖卡、右邊功能清單卡，最下方是進班開關。
export default function MapPage() {
  return (
    <div className="ppt-map-page">
      <div className="ppt-map-body">
        <TownMap />
        <FunctionList />
      </div>
      <EntryToggle />
    </div>
  )
}
