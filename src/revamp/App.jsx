import { PAGES } from './app/app-store.js'
import { openConnectionDialog } from './app/connection-dialog.js'
import ReadErrorBoundary from './app/ReadErrorBoundary.jsx'
import MapHeader from './app/slots/MapHeader.jsx'
import MapSlot from './app/slots/MapSlot.jsx'
import WorkHeader from './app/slots/WorkHeader.jsx'
import WorkSlot from './app/slots/WorkSlot.jsx'
import { useAppState, useConfirmedRows, useDialogStack, useSyncSummary } from './app/use-app.js'
import ClassBellHeader from './bell/ClassBellHeader.jsx'
import { syncBanners } from './status/sync-rules.js'
import DialogLayer from './ui/DialogLayer.jsx'
import SyncBanner from './ui/SyncBanner.jsx'
import './app/app.css'

// 新版入口骨架：由上到下是橫幅區、頁首區、頁面區，另有一個視窗層。
// 沒有本機登入紀錄或沒有目前班級時，不顯示頁首指示與橫幅，頁面區是空的。
// 每一頁有自己的頁面元件（Slot）與頁首元件（Header），兩頁各改各的檔。
const PAGE_MOUNTS = Object.freeze({
  [PAGES.map]: { label: '小鎮地圖', Slot: MapSlot, Header: MapHeader },
  [PAGES.work]: { label: '工作畫面', Slot: WorkSlot, Header: WorkHeader },
})

function isInClass({ status, login, scope }) {
  return status === 'ready' && login !== null && scope !== null && login.accountId === scope.accountId
}

function openConnection(opener) {
  openConnectionDialog({ returnFocus: opener })
}

// 橫幅區與頁首區：同一份同步摘要算出頁首指示與最多一條橫幅。頁首裡面由目前那一頁的頁首元件畫。
function ClassChrome() {
  const { scope, page, reloginAction } = useAppState()
  const summary = useSyncSummary()
  const classRows = useConfirmedRows('class')
  const className = classRows?.find(row => row.key.class_id === scope.classId)?.value?.name ?? ''
  const banners = summary ? syncBanners(summary, summary.checkedAt) : []
  const { Header } = PAGE_MOUNTS[page]

  function handleBannerAction(actionId, button) {
    if (actionId === 'relogin') reloginAction()
    else openConnection(button)
  }

  return (
    <>
      <div className="ppt-banners">
        {banners.map(banner => <SyncBanner key={banner.kind} banner={banner} onAction={handleBannerAction} />)}
      </div>
      <header className="ppt-header">
        {typeof __PPT_TEST_HOOKS__ !== 'undefined' && __PPT_TEST_HOOKS__
          ? <ClassBellHeader header={Header} scope={scope} classroomName={className} summary={summary} onOpenConnection={openConnection} />
          : <Header classroomName={className} summary={summary} onOpenConnection={openConnection} />}
      </header>
    </>
  )
}

// 一次只放目前那一頁的掛載點；頁面內容由各頁的元件決定。
// 掛載點與頁面區都加 tabIndex={-1}：關閉視窗後開啟者已不在時，焦點放到這裡（只由程式放上，Tab 不會停）。
function PageMount({ page }) {
  const { label, Slot } = PAGE_MOUNTS[page]
  return (
    <section className="ppt-page" data-page={page} aria-label={label} tabIndex={-1}>
      <ReadErrorBoundary key={page}>
        <Slot />
      </ReadErrorBoundary>
    </section>
  )
}

export default function App() {
  const state = useAppState()
  const hasDialogs = useDialogStack().length > 0
  const inClass = isInClass(state)
  const classKey = inClass ? `${state.scope.accountId}:${state.scope.classId}` : 'none'

  return (
    <div className="ppt-app" data-app-status={state.status}>
      <div className="ppt-shell" inert={hasDialogs}>
        {inClass ? (
          <ReadErrorBoundary key={classKey}>
            <ClassChrome />
          </ReadErrorBoundary>
        ) : (
          <>
            <div className="ppt-banners" />
            <header className="ppt-header" />
          </>
        )}
        <main className="ppt-pages" tabIndex={-1}>
          {state.status === 'error' && (
            <p className="ppt-app-error" role="alert">打不開這台裝置上的資料，請關掉其他呼嚕嚕小鎮分頁後重新整理</p>
          )}
          {inClass && <PageMount page={state.page} />}
        </main>
      </div>
      <DialogLayer />
    </div>
  )
}
