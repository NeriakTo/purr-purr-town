import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import SiteErrorBoundary from './app/SiteErrorBoundary.jsx'
import { setReloginAction, startApp } from './app/app-store.js'
import { startSyncRuntime } from './app/sync-runtime-browser.js'
import { openTeacherRelogin } from './teacher-entry/open-relogin.js'
import TeacherRoot from './teacher-entry/TeacherRoot.jsx'
import { preferClosestControl } from './ui/appearance-hit-area.js'
import './ui/tokens.css'
import './ui/task-type-tokens.css'
import './ui/look-tokens.css'
import './ui/appearance.css'

setReloginAction(openTeacherRelogin)
document.addEventListener('click', preferClosestControl, { capture: true })
startApp()
startSyncRuntime({ backendOrigin: __PPT_BACKEND_ORIGIN__, gasUrl: __PPT_GAS_URL__ })

// 只有 --mode test 的建置會執行這段。正式建置時條件是常數 false，
// 整段連同動態載入的測試入口模組都會在建置時移除（test/build/revamp-build.test.js 驗證）。
if (__PPT_TEST_HOOKS__) {
  const root = createRoot(document.getElementById('root'))
  import('./testing/TestRoot.jsx')
    .then(module => {
      const TestRoot = module.default
      root.render(<StrictMode><SiteErrorBoundary><TestRoot renderTeacher={options => <TeacherRoot {...options} />} /></SiteErrorBoundary></StrictMode>)
    })
    .catch(error => {
      console.error('測試入口載入失敗', error)
    })
} else {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <SiteErrorBoundary><TeacherRoot /></SiteErrorBoundary>
    </StrictMode>,
  )
}
