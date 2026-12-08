import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack } from '../app/dialog-stack.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { cleanSpreadsheetFilename } from '../export/spreadsheet.js'
import { canExportClass } from '../read/backup-availability.js'
import { createReadSync } from '../read/read-sync.js'
import { sameWorkspace, withScopeLogin } from '../session/login-identity.js'
import { getClassStateInTransaction, getLocalLoginInTransaction, runStorageTransaction } from '../storage/queue-storage.js'
import { useOnline } from '../teacher-entry/use-online.js'
import { BackupTransportContext } from './backup-transport.js'

const timestamp = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const failed = '無法匯出備份檔，請再試一次'
const missing = '未收到備份檔，連線後可再試'
const forbidden = '這個班目前無法匯出'
const handoffFailed = '已匯出，無法啟動下載'

function downloadBackup(backup, name, host) {
  const safeName = name.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_')
  const date = new Date(backup.exported_at).toISOString().slice(0, 10).replaceAll('-', '')
  const filename = cleanSpreadsheetFilename('ppt_backup_' + safeName + '_' + date + '.json')
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }))
  try {
    link.href = url
    link.download = filename
    host.append(link)
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

function inBackupWorkspace(db, scope, signal, isActive, work) {
  return runStorageTransaction(db, ['localLogin', 'classState'], 'readonly', async tx => {
    const [login, state] = await Promise.all([getLocalLoginInTransaction(tx), getClassStateInTransaction(tx, scope)])
    if (!isActive() || !sameWorkspace(scope.login, login) ||
        (state.clearGeneration ?? 0) !== (scope.clearGeneration ?? 0)) return undefined
    return work(state)
  }, { signal })
}

export function ClassBackup({ db, scope, metadata, isActive, readFailed }) {
  const online = useOnline()
  const transportFor = useContext(BackupTransportContext)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(null)

  useLayoutEffect(() => {
    function invalidate() {
      const current = request.current
      if (current && !current.isActive()) current.controller.abort()
    }
    const unsubscribeApp = appStore.subscribe(invalidate)
    const unsubscribeDialog = dialogStack.subscribe(invalidate)
    return () => {
      unsubscribeApp()
      unsubscribeDialog()
      request.current?.controller.abort()
    }
  }, [])

  async function exportNow(event) {
    if (request.current || !metadata?.available || !online || navigator.onLine === false || !isActive()) return
    const { login } = appStore.getState()
    if (!login || login.accountId !== scope.accountId || (scope.login && !sameWorkspace(scope.login, login))) return

    const original = withScopeLogin({ ...scope }, login)
    const controller = new AbortController()
    const { signal } = controller
    const current = () => !signal.aborted && isActive() && sameWorkspace(login, appStore.getState().login)
    const host = event.currentTarget.closest('[data-ppt-dialog]')
    const { name } = metadata
    request.current = { controller, isActive: current }
    setBusy(true)
    setError('')
    try {
      const available = await inBackupWorkspace(db, original, signal, current, canExportClass)
      if (!current() || available === undefined) return
      if (!available) return setError(forbidden)
      if (navigator.onLine === false) return setError(missing)
      // 這個可中止的傳輸已包含直連標頭遺失時的備援，匯出只使用它的 send。
      const transport = transportFor?.({ db, scope: original, signal }) ??
        getSyncRuntime()?.getCheckinRoundContext(signal)
      if (!transport) return setError(failed)

      const outcome = await createReadSync({ db, transport }).exportClass(original, { signal })
      if (!current() || outcome.kind === 'stopped' || outcome.kind === 'account_changed') return

      // 交付連結時持有登入與班級狀態的讀取交易，讓先完成的清除或登出擋在產檔之前。
      const result = await inBackupWorkspace(db, original, signal, current, state => {
        if (outcome.kind === 'class_forbidden') return forbidden
        if (outcome.kind === 'unreachable') return missing
        if (outcome.kind !== 'success') return failed
        if (!canExportClass(state)) return forbidden
        try {
          if (!host?.isConnected) return undefined
          downloadBackup(outcome.backup, name, host)
          return ''
        } catch {
          return handoffFailed
        }
      })
      if (result === undefined || !current()) return
      if (outcome.kind === 'success' || outcome.kind === 'class_forbidden') appStore.notifyDataChanged()
      setError(result)
    } catch {
      if (current()) setError(failed)
    } finally {
      request.current = null
      if (current()) setBusy(false)
    }
  }

  const last = metadata?.lastExportAt
  const lastTime = typeof last === 'string' ? Date.parse(last) : NaN
  const displayTime = Number.isFinite(lastTime) ? '上次匯出 ' + timestamp.format(lastTime).replaceAll('-', '/') :
    last === null ? '尚未匯出' : undefined
  const accessMessage = metadata?.awaitsConfirmation ? '班級建好後才能匯出' : metadata && !metadata.available ? forbidden : ''
  const offlineMessage = !online && '離線時不能匯出，連線後再按'

  return <section className="ppt-settings__section ppt-settings__backup">
    <h3>備份</h3>
    <div className="ppt-settings__backup-row"><button type="button" className="ppt-look-btn" title="從伺服器取整班資料存成檔案，檔名帶班名與日期"
      disabled={!metadata || metadata.awaitsConfirmation}
      aria-disabled={!online || busy || !metadata?.available || undefined} onClick={exportNow}><AppearanceIcon><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></AppearanceIcon>匯出備份檔</button>
    {displayTime && !metadata?.awaitsConfirmation && <p>{displayTime}</p>}</div>
    <p role="status">{busy ? '匯出中' : !metadata && !readFailed ? '載入中' : ''}</p>
    {offlineMessage && <p>{offlineMessage}</p>}
    {accessMessage && error !== accessMessage && <p>{accessMessage}</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}
