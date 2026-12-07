import { getLocalLogin, isCurrentClass, openQueueDatabase } from '../storage/queue-storage.js'
import { sameWorkspace, withScopeLogin } from '../session/login-identity.js'
import { dialogStack } from './dialog-stack.js'

// 新版入口的狀態：本機資料庫、本機登入紀錄、目前班級、目前頁面、同步摘要的注入值、資料版號。
// 只存狀態、不發一次性事件，晚到的訂閱者（例如測試入口）照樣讀得到目前的樣子。
// 目前班級先放在這裡（不寫進資料庫），由登入選班之後呼叫 setCurrentClass。

export const PAGES = Object.freeze({ map: 'map', work: 'work' })
export const DEFAULT_PAGE = PAGES.map

// 同步摘要裡已併入的介面還沒提供的三項：離線、卡住筆數、卡住那一筆後面在等的筆數。
export const DEFAULT_SYNC_INPUTS = Object.freeze({ offline: false, stuck: 0, wait: 0 })

const PAGE_VALUES = new Set(Object.values(PAGES))
const noop = () => {}

function defaultReport(message, error) {
  console.error(message, error)
}

function isNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function validateScope(scope, login) {
  if (scope === null) return null
  const { accountId, classId } = scope ?? {}
  if (typeof accountId !== 'string' || !accountId || typeof classId !== 'string' || !classId) {
    throw new TypeError('目前班級需要非空字串的 accountId 與 classId')
  }
  return Object.freeze(withScopeLogin({ accountId, classId, ...(scope.clearGeneration && { clearGeneration: scope.clearGeneration }) }, login?.accountId === accountId ? login : null))
}

function validateSyncInputs(patch) {
  for (const [field, value] of Object.entries(patch ?? {})) {
    if (!Object.hasOwn(DEFAULT_SYNC_INPUTS, field)) throw new TypeError(`同步摘要沒有可注入的欄位 ${field}`)
    if (field === 'offline' ? typeof value !== 'boolean' : !isNonNegativeInteger(value)) {
      throw new TypeError(`同步摘要的 ${field} 型別不對`)
    }
  }
}

export function createAppStore({ openDatabase = () => openQueueDatabase(), readLogin = getLocalLogin, report = defaultReport } = {}) {
  let state = Object.freeze({
    status: 'idle',
    db: null,
    error: null,
    login: null,
    scope: null,
    enteringClass: false,
    page: DEFAULT_PAGE,
    syncInputs: DEFAULT_SYNC_INPUTS,
    dataVersion: 0,
    logoutVersion: 0,
    classClearVersion: 0,
    reloginAction: noop,
  })
  const listeners = new Set()
  const dataListeners = new Set()
  let opening = null
  let loginReads = 0
  let entryToken = null
  let focusedClearVersion = 0
  let classArchiveFocus = null

  function setState(patch) {
    const changed = Object.entries(patch).some(([key, value]) => !Object.is(state[key], value))
    if (!changed) return
    state = Object.freeze({ ...state, ...patch })
    for (const listener of [...listeners]) listener()
  }

  const entryWait = {
    start(accountId) {
      const token = { accountId }
      entryToken = token
      setState({ enteringClass: true })
      return token
    },
    end(token) {
      if (entryToken === token) setState({ enteringClass: false })
    },
    isCurrent: token => entryToken === token,
  }

  function leaveClearedClass(scope) {
    if (state.scope !== scope) return
    dialogStack.clear()
    entryToken = null
    setState({ scope: null, page: DEFAULT_PAGE, enteringClass: false, classClearVersion: state.classClearVersion + 1 })
  }

  // 登入紀錄會被其他動作改掉（到期、重新登入），每次資料變更都重讀；只採用最後一次讀到的。
  async function refreshLogin(db, startup = false) {
    const read = ++loginReads
    try {
      const scope = state.scope
      const [loginRecord, classCurrent] = scope
        ? await Promise.all([readLogin(db), isCurrentClass(db, scope)])
        : [await readLogin(db), true]
      const login = loginRecord ?? null
      if (read !== loginReads) return
      if (!classCurrent) leaveClearedClass(scope)
      const patch = { login }
      const workspaceChanged = state.login?.accountId !== login?.accountId ||
        ((state.login?.workspaceId || login?.workspaceId) && state.login && !sameWorkspace(state.login, login))
      if (state.status === 'ready' && workspaceChanged) {
        if (state.login) dialogStack.clear()
        if (state.login && !login) patch.logoutVersion = state.logoutVersion + 1
        if (entryToken && (state.login || entryToken.accountId !== login?.accountId)) {
          entryToken = null
          patch.enteringClass = false
        }
        if (state.scope && (state.login || state.scope.accountId !== login?.accountId)) {
          patch.scope = null
          patch.page = DEFAULT_PAGE
        }
      }
      setState(patch)
    } catch (error) {
      report('讀取本機登入紀錄失敗', error)
      if (startup) throw error
    }
  }

  async function openOnce() {
    setState({ status: 'loading' })
    let db
    try {
      db = await openDatabase()
    } catch (error) {
      report('本機資料庫開啟失敗', error)
      setState({ status: 'error', error })
      throw error
    }
    try {
      await refreshLogin(db, true)
    } catch (error) {
      db.close()
      setState({ status: 'error', error })
      throw error
    }
    setState({ status: 'ready', db })
    return db
  }

  function start() {
    opening ??= openOnce()
    return opening
  }

  function navigateTo(page) {
    if (!PAGE_VALUES.has(page)) throw new TypeError(`沒有這個頁面：${page}`)
    setState({ page })
  }

  function notifyDataChanged() {
    setState({ dataVersion: state.dataVersion + 1 })
    for (const listener of [...dataListeners]) listener()
    if (state.db) return refreshLogin(state.db)
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start,
    whenDatabaseReady: start,
    entryWait,
    consumeClassClearFocus() {
      if (focusedClearVersion === state.classClearVersion) return false
      focusedClearVersion = state.classClearVersion
      return true
    },
    requestClassArchiveFocus() {
      if (state.scope && state.login?.accountId === state.scope.accountId) {
        classArchiveFocus = { classId: state.scope.classId, login: state.login }
      }
    },
    consumeClassArchiveFocus(login) {
      const pending = classArchiveFocus
      classArchiveFocus = null
      return pending && !state.scope && sameWorkspace(pending.login, login) ? pending.classId : null
    },
    finishClassClear(scope) {
      if (scope) leaveClearedClass(scope)
      else if (!state.scope) setState({ classClearVersion: state.classClearVersion + 1 })
      notifyDataChanged()
    },
    finishLogout(expected) {
      if (sameWorkspace(expected, state.login)) {
        loginReads++
        entryToken = null
        setState({ login: null, scope: null, enteringClass: false, page: DEFAULT_PAGE, logoutVersion: state.logoutVersion + 1 })
      }
      notifyDataChanged()
    },
    setCurrentClass(scope, page = DEFAULT_PAGE) {
      if (!PAGE_VALUES.has(page)) throw new TypeError(`沒有這個頁面：${page}`)
      const nextScope = validateScope(scope, state.login)
      entryToken = null
      setState({ scope: nextScope, page, enteringClass: false })
    },
    getCurrentClass: () => state.scope,
    navigateTo,
    getCurrentPage: () => state.page,
    setSyncInputs(patch) {
      validateSyncInputs(patch)
      const next = { ...state.syncInputs, ...patch }
      const same = Object.keys(DEFAULT_SYNC_INPUTS).every(key => next[key] === state.syncInputs[key])
      if (!same) setState({ syncInputs: Object.freeze(next) })
    },
    setReloginAction(action) {
      if (typeof action !== 'function') throw new TypeError('重新登入的動作必須是函式')
      setState({ reloginAction: action })
    },
    notifyDataChanged,
    subscribeDataChanged(listener) {
      dataListeners.add(listener)
      return () => dataListeners.delete(listener)
    },
  }
}

// 整個網頁共用的一份。畫面與測試入口都經由下面的函式操作它。
export const appStore = createAppStore()

// 入口啟動：開本機資料庫一次。失敗已記錄並反映在狀態上（畫面顯示一句話），這裡不再往外丟。
export const startApp = () => appStore.start().catch(() => undefined)
export const whenDatabaseReady = () => appStore.whenDatabaseReady()
export const navigateTo = page => appStore.navigateTo(page)
export const getCurrentPage = () => appStore.getCurrentPage()
export const setCurrentClass = scope => appStore.setCurrentClass(scope)
export const getCurrentClass = () => appStore.getCurrentClass()
export const setSyncInputs = patch => appStore.setSyncInputs(patch)
export const setReloginAction = action => appStore.setReloginAction(action)
export const notifyDataChanged = () => appStore.notifyDataChanged()
export const subscribeDataChanged = listener => appStore.subscribeDataChanged(listener)
