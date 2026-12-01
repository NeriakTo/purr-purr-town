import { openFunction } from '../app/functions.js'
import { ConnectionIndicator } from '../attention/SyncNotices.jsx'
import Icon from '../ui/Icon.jsx'
import { BACK_TO_LIST_ICON } from './map-icons.js'
import { machineDate, useDeviceDate } from './today.js'
import './band.css'
import './map-topbar.css'

// 小鎮地圖頁的頂列：第 4 版深色切面。左邊白卡是班名、日期、同步指示與鈴鐺的位置，右邊是進入小鎮與返回列表。
// 兩顆鈕和其他入口一樣呼叫 openFunction(代號, { returnFocus })，不自己切頁。
function openFrom(code) {
  return event => openFunction(code, { returnFocus: event.currentTarget })
}

export default function MapTopBar({ classroomName, summary, onOpenConnection, bell }) {
  const today = useDeviceDate()
  return (
    <div className="ppt-band ppt-map-topbar">
      <div className="ppt-band-card ppt-map-topbar__card">
        <div className="ppt-map-topbar__title">
          <div className="ppt-class-name" title={classroomName || undefined}>{classroomName}</div>
          <time className="ppt-map-topbar__date" dateTime={machineDate(today)}>{today}</time>
        </div>
        <div className="ppt-map-topbar__status">
          <ConnectionIndicator summary={summary} onOpenConnection={onOpenConnection} />
          <div className="ppt-map-topbar__bell" data-ppt-bell-slot="">{bell}</div>
        </div>
      </div>
      <div className="ppt-map-topbar__actions">
        <button type="button" className="ppt-band-button ppt-band-button--primary" onClick={openFrom('enter-town')}>
          進入小鎮
        </button>
        <button type="button" className="ppt-band-button" title="返回村莊列表" onClick={openFrom('back-to-list')}>
          <Icon {...BACK_TO_LIST_ICON} />
          返回列表
        </button>
      </div>
    </div>
  )
}
