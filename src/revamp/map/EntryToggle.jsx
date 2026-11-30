import { useEffect, useState } from 'react'
import { appStore, PAGES } from '../app/app-store.js'
import { readEntryPage, saveEntryPage } from '../app/entry-page.js'
import { useAppState } from '../app/use-app.js'

// 地圖頁最下方的進班開關：勾起來＝下次選完班直接進工作畫面。存在這台裝置、依目前班級的帳號記。
// 讀到之前先照預設（不勾）；存不進去時勾選狀態退回原本的樣子。
export default function EntryToggle() {
  const { db, scope, dataVersion } = useAppState()
  const accountId = scope?.accountId ?? null
  const [saved, setSaved] = useState({ accountId: null, page: PAGES.map })

  useEffect(() => {
    if (!db || !accountId) return undefined
    let active = true
    readEntryPage(db, accountId).then(
      page => { if (active) setSaved({ accountId, page }) },
      error => console.error('讀取進班開關失敗', error),
    )
    return () => { active = false }
  }, [db, accountId, dataVersion])

  const checked = saved.accountId === accountId && saved.page === PAGES.work

  function handleChange(event) {
    const previous = saved
    const page = event.target.checked ? PAGES.work : PAGES.map
    setSaved({ accountId, page })
    saveEntryPage(db, accountId, page).then(() => appStore.notifyDataChanged()).catch(error => {
      console.error('儲存進班開關失敗', error)
      setSaved(previous)
    })
  }

  return (
    <div className="ppt-map-sheet ppt-map-entry">
      <label className="ppt-button ppt-map-entry__label">
        <input type="checkbox" checked={checked} disabled={!db || !accountId} onChange={handleChange} />
        下次直接進工作畫面
      </label>
    </div>
  )
}
