import { getAccountSetting, getLocalLogin, isCurrentClass, saveAccountSetting } from '../storage/queue-storage.js'
import { appStore, PAGES } from './app-store.js'
import { ensurePinUnlocked } from '../pin/ensure-pin.js'
import { sameWorkspace } from '../session/login-identity.js'

// 進班開關：選班後先到小鎮地圖或直接到工作畫面。存在這台裝置、依帳號記（帳號設定 entryPage），
// 不是班級資料、不是操作，不進待送清單。預設先看地圖。
// 地圖頁最下方的勾選框讀寫它；登入選班那一包選完班呼叫 enterClass(scope)。
export const ENTRY_PAGE_SETTING = 'entryPage'
const ENTRY_PAGES = new Set([PAGES.map, PAGES.work])
const DEFAULT_ENTRY_PAGE = PAGES.map

function requireAccount(accountId) {
  if (typeof accountId !== 'string' || !accountId) throw new TypeError('進班開關要依帳號記，需要非空字串的帳號')
}

// 回傳 'map' 或 'work'；沒存過或存的值認不得時是預設的 'map'。
export async function readEntryPage(db, accountId) {
  requireAccount(accountId)
  const value = await getAccountSetting(db, accountId, ENTRY_PAGE_SETTING)
  return ENTRY_PAGES.has(value) ? value : DEFAULT_ENTRY_PAGE
}

export async function saveEntryPage(db, accountId, page) {
  requireAccount(accountId)
  if (!ENTRY_PAGES.has(page)) throw new TypeError(`進班開關只能是 map 或 work，收到 ${page}`)
  await saveAccountSetting(db, accountId, ENTRY_PAGE_SETTING, page)
}

// 先讀這個帳號的設定，再換班（換班時頁面回到地圖），設定是工作畫面就接著切過去。回傳進到哪一頁。
// 讀設定失敗時往外丟，不換班；呼叫端決定怎麼告訴使用者。
export function createEnterClass({
  whenDatabaseReady, setCurrentClass, navigateTo, authorize = () => true, readPage = readEntryPage, entryWait,
}) {
  return async function enterClass(scope) {
    const token = entryWait?.start(scope?.accountId)
    const isCurrent = () => !entryWait || entryWait.isCurrent(token)
    let db
    let page
    try {
      db = await whenDatabaseReady()
      if (!isCurrent()) return null
      page = await readPage(db, scope?.accountId)
    } finally {
      entryWait?.end(token)
    }
    if (!isCurrent()) return null
    if (!await authorize(db, scope, page)) return null
    if (!isCurrent()) return null
    setCurrentClass(scope)
    if (page === PAGES.work) navigateTo(PAGES.work)
    return page
  }
}

export const enterClass = createEnterClass({
  whenDatabaseReady: () => appStore.whenDatabaseReady(),
  setCurrentClass: scope => appStore.setCurrentClass(scope),
  navigateTo: page => appStore.navigateTo(page),
  entryWait: appStore.entryWait,
  async authorize(db, scope, page) {
    const login = await getLocalLogin(db)
    if (!login || login.accountId !== scope.accountId || (scope.login && !sameWorkspace(scope.login, login)) ||
        !await isCurrentClass(db, scope)) return false
    const allowed = await ensurePinUnlocked({ db, scope: { ...scope, login, teacherName: login.teacherName },
      reason: scope.classroomName && page === PAGES.map ? scope.classroomName + '｜小鎮地圖' :
        page === PAGES.map ? '小鎮地圖' : scope.classroomName ?? '進入小鎮' })
    return allowed && sameWorkspace(login, await getLocalLogin(db)) && await isCurrentClass(db, scope)
  },
})
