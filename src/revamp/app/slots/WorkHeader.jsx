import WorkTopBar from '../../work/WorkTopBar.jsx'

// 工作畫面的頁首內容：畫在 <header className="ppt-header"> 裡面，是第 4 版深色切面的頁首（work/WorkTopBar.jsx）。
// 班名、同步摘要與開「連線與待送」的函式由 App.jsx 傳入（橫幅與頁首指示共用同一份同步摘要），
// 頁首另外要用的資料（達成率）由頁首元件自己讀。
export default function WorkHeader({ classroomName, summary, onOpenConnection, bell }) {
  return <WorkTopBar classroomName={classroomName} summary={summary} onOpenConnection={onOpenConnection} bell={bell} />
}
