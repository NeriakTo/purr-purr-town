import { PAGES } from './app/app-store.js'
import ReadErrorBoundary from './app/ReadErrorBoundary.jsx'
import MapSlot from './app/slots/MapSlot.jsx'
import WorkSlot from './app/slots/WorkSlot.jsx'
import { useAppState, useDialogStack } from './app/use-app.js'
import DialogLayer from './ui/DialogLayer.jsx'
import './app/app.css'

// 新版入口骨架：由上到下是橫幅區、頁首區、頁面區，另有一個視窗層。
// 沒有本機登入紀錄或沒有目前班級時，不顯示頁首指示與橫幅，頁面區是空的。
const PAGE_MOUNTS = Object.freeze({
  [PAGES.map]: { label: '小鎮地圖', Slot: MapSlot },
  [PAGES.work]: { label: '工作畫面', Slot: WorkSlot },
})

function isInClass({ status, login, scope }) {
  return status === 'ready' && login !== null && scope !== null && login.accountId === scope.accountId
}

// 一次只放目前那一頁的掛載點；頁面內容由各頁的元件決定。
function PageMount({ page }) {
  const { label, Slot } = PAGE_MOUNTS[page]
  return (
    <section className="ppt-page" data-page={page} aria-label={label}>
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

  return (
    <div className="ppt-app" data-app-status={state.status}>
      <div className="ppt-shell" inert={hasDialogs}>
        <div className="ppt-banners" />
        <header className="ppt-header" />
        <main className="ppt-pages">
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
