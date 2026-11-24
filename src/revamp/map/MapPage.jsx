import EntryToggle from './EntryToggle.jsx'
import FunctionList from './FunctionList.jsx'
import './map-page.css'

// 小鎮地圖頁頂列以下的內容：功能清單，最下方是進班開關。
export default function MapPage() {
  return (
    <div className="ppt-map-page">
      <div className="ppt-map-body">
        <FunctionList />
      </div>
      <EntryToggle />
    </div>
  )
}
