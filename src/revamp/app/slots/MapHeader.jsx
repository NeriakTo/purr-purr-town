import MapTopBar from '../../map/MapTopBar.jsx'

// 小鎮地圖頁的頁首內容：畫在 <header className="ppt-header"> 裡面，是第 4 版深色切面的頂列（map/MapTopBar.jsx）。
// 班名、同步摘要與開「連線與待送」的函式由 App.jsx 傳入（橫幅與頁首指示共用同一份同步摘要），
// 頁首另外要用的資料由頂列元件自己讀。
export default function MapHeader({ classroomName, summary, onOpenConnection, bell }) {
  return <MapTopBar classroomName={classroomName} summary={summary} onOpenConnection={onOpenConnection} bell={bell} />
}
