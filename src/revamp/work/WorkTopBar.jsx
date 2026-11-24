import { navigateTo, PAGES } from '../app/app-store.js'
import { openDialog } from '../app/dialog-stack.js'
import { FUNCTIONS, openFunction } from '../app/functions.js'
import { FUNCTION_ICONS } from '../map/map-icons.js'
import Icon from '../ui/Icon.jsx'
import SyncIndicator from '../ui/SyncIndicator.jsx'
import { BACK_TO_LIST_LARGE_ICON, MAP_BUTTON_ICON, STUDENT_CHECKIN_ICON } from './work-icons.js'
import '../map/band.css'
import './work-topbar.css'

// 工作畫面的頁首：第 4 版深色切面（外觀類別和地圖頁頂列共用 map/band.css）。
// 左邊白卡由左到右是地圖鈕、班名欄（上：班名；下：進度條）、達成率、同步指示、鈴鐺的位置；
// 中間留一段小島的空位；右邊十一顆鈕：九個功能、學生點收、返回列表。
// 九個功能與返回列表都呼叫 openFunction(代號, { returnFocus })，不自己開視窗、不自己切頁。
// 鈴鐺的位置是白卡裡 [data-ppt-bell-slot] 那個空容器，鈴鐺那一包把鈴鐺放進去。
const DIALOG_FUNCTIONS = FUNCTIONS.filter(item => item.kind === 'dialog')

function openFrom(code) {
  return event => openFunction(code, { returnFocus: event.currentTarget })
}

// 學生點收模式還沒有做：先開一個只有標題與關閉鈕的共用視窗，學生點收模式那兩包再換成確認小框。
function openStudentCheckin(event) {
  openDialog({ title: '學生點收', returnFocus: event.currentTarget })
}

export default function WorkTopBar({ classroomName, summary, onOpenConnection }) {
  return (
    <div className="ppt-band ppt-work-topbar">
      <div className="ppt-band-card ppt-work-topbar__card">
        <button type="button" className="ppt-work-topbar__map" title="回到小鎮地圖" onClick={() => navigateTo(PAGES.map)}>
          <Icon {...MAP_BUTTON_ICON} />
          地圖
        </button>
        <div className="ppt-work-topbar__mid">
          <div className="ppt-work-topbar__name-col">
            <div className="ppt-class-name" title={classroomName || undefined}>{classroomName}</div>
            <div className="ppt-work-topbar__bar" aria-hidden="true" />
          </div>
          <div className="ppt-work-topbar__rate">
            <span className="ppt-work-topbar__rate-label">達成率</span>
            <span className="ppt-work-topbar__rate-value" />
          </div>
        </div>
        <div className="ppt-work-topbar__status">
          {summary && <SyncIndicator summary={summary} onOpen={onOpenConnection} />}
          <span className="ppt-work-topbar__bell" data-ppt-bell-slot="" />
        </div>
      </div>
      <div className="ppt-work-topbar__island" aria-hidden="true" />
      <div className="ppt-work-topbar__nav">
        {DIALOG_FUNCTIONS.map(({ code, name }) => (
          <button key={code} type="button" className="ppt-band-button ppt-work-topbar__fn" data-ppt-function={code} onClick={openFrom(code)}>
            <Icon {...FUNCTION_ICONS[code]} />
            {name}
          </button>
        ))}
        <button type="button" className="ppt-band-button ppt-work-topbar__fn ppt-work-topbar__fn--student" title="進入學生點收模式" onClick={openStudentCheckin}>
          <Icon {...STUDENT_CHECKIN_ICON} />
          學生點收
        </button>
        <button type="button" className="ppt-band-button ppt-work-topbar__fn" data-ppt-function="back-to-list" title="返回村莊列表" onClick={openFrom('back-to-list')}>
          <Icon {...BACK_TO_LIST_LARGE_ICON} />
          返回列表
        </button>
      </div>
    </div>
  )
}
