import SyncIndicator from '../../ui/SyncIndicator.jsx'

// 小鎮地圖頁的頁首內容：畫在 <header className="ppt-header"> 裡面。入口骨架只放班名與同步指示，
// 和工作畫面的 WorkHeader 一樣；地圖頁那一包只改這個檔。
// 班名、同步摘要與開「連線與待送」的函式由 App.jsx 傳入（橫幅與頁首指示共用同一份同步摘要），
// 頁首另外要用的資料由這個元件自己讀。
export default function MapHeader({ classroomName, summary, onOpenConnection }) {
  return (
    <div className="ppt-header-band">
      <div className="ppt-brand">
        <div className="ppt-class-name">{classroomName}</div>
        {summary && <SyncIndicator summary={summary} onOpen={onOpenConnection} />}
      </div>
    </div>
  )
}
