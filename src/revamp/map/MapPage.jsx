import EntryToggle from './EntryToggle.jsx'
import FunctionList from './FunctionList.jsx'
import TownMap from './TownMap.jsx'
import './map-page.css'

// 小鎮地圖頁頂列以下的內容。容器 1024 以上：左邊地圖卡、右邊功能清單卡；1024 以下改單欄，
// 地圖卡收起、換成一條不能點的裝飾帶位置，接著九列清單。最下方都是進班開關。
// 裝飾帶位置現在只有海色底，圖由之後的包放進 [data-ppt-map-deco] 裡。
export default function MapPage() {
  return (
    <div className="ppt-map-page">
      <div className="ppt-map-body">
        <div className="ppt-map-deco" data-ppt-map-deco="" aria-hidden="true" />
        <TownMap />
        <FunctionList />
      </div>
      <EntryToggle />
    </div>
  )
}
