import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { getAccountSetting, openQueueDatabase } from '../storage/queue-storage.js'
import { createAppStore, PAGES } from './app-store.js'
import { createEnterClass, ENTRY_PAGE_SETTING, readEntryPage, saveEntryPage } from './entry-page.js'

// 進班開關：選班後先到小鎮地圖或工作畫面。存在這台裝置、依帳號記；預設先看地圖。
const SCOPE_A = Object.freeze({ accountId: 'account-a', classId: 'class-1' })
const SCOPE_B = Object.freeze({ accountId: 'account-b', classId: 'class-9' })

function freshDatabase() {
  return openQueueDatabase({ factory: new IDBFactory() })
}

function storeOn(db) {
  const store = createAppStore({ openDatabase: () => Promise.resolve(db), report: vi.fn() })
  const enterClass = createEnterClass({
    whenDatabaseReady: () => store.whenDatabaseReady(),
    setCurrentClass: scope => store.setCurrentClass(scope),
    navigateTo: page => store.navigateTo(page),
  })
  return { store, enterClass }
}

describe('進班開關的設定', () => {
  it('沒存過時讀到預設值「先看地圖」', async () => {
    const db = await freshDatabase()
    expect(await readEntryPage(db, SCOPE_A.accountId)).toBe('map')
  })

  it('存了「工作畫面」讀回「工作畫面」，再存「地圖」讀回「地圖」', async () => {
    const db = await freshDatabase()
    await saveEntryPage(db, SCOPE_A.accountId, 'work')
    expect(await readEntryPage(db, SCOPE_A.accountId)).toBe('work')
    await saveEntryPage(db, SCOPE_A.accountId, 'map')
    expect(await readEntryPage(db, SCOPE_A.accountId)).toBe('map')
  })

  it('兩個帳號各存各的，互不影響', async () => {
    const db = await freshDatabase()
    await saveEntryPage(db, SCOPE_A.accountId, 'work')
    expect(await readEntryPage(db, SCOPE_B.accountId)).toBe('map')
    await saveEntryPage(db, SCOPE_B.accountId, 'work')
    await saveEntryPage(db, SCOPE_A.accountId, 'map')
    expect(await readEntryPage(db, SCOPE_A.accountId)).toBe('map')
    expect(await readEntryPage(db, SCOPE_B.accountId)).toBe('work')
  })

  it('存在帳號設定裡，名稱是 entryPage', async () => {
    const db = await freshDatabase()
    await saveEntryPage(db, SCOPE_A.accountId, 'work')
    expect(ENTRY_PAGE_SETTING).toBe('entryPage')
    expect(await getAccountSetting(db, SCOPE_A.accountId, 'entryPage')).toBe('work')
  })

  it('讀到認不得的值時當成預設值', async () => {
    const db = await freshDatabase()
    const { saveAccountSetting } = await import('../storage/queue-storage.js')
    await saveAccountSetting(db, SCOPE_A.accountId, ENTRY_PAGE_SETTING, 'somewhere')
    expect(await readEntryPage(db, SCOPE_A.accountId)).toBe('map')
  })

  it('沒有帳號或值不對時拒絕，不寫進去', async () => {
    const db = await freshDatabase()
    await expect(readEntryPage(db, '')).rejects.toThrow(TypeError)
    await expect(readEntryPage(db, undefined)).rejects.toThrow(TypeError)
    await expect(saveEntryPage(db, undefined, 'work')).rejects.toThrow(TypeError)
    await expect(saveEntryPage(db, SCOPE_A.accountId, 'list')).rejects.toThrow(TypeError)
    expect(await readEntryPage(db, SCOPE_A.accountId)).toBe('map')
  })
})

describe('進班函式', () => {
  it('沒設定時進班停在小鎮地圖', async () => {
    const db = await freshDatabase()
    const { store, enterClass } = storeOn(db)
    expect(await enterClass(SCOPE_A)).toBe('map')
    expect(store.getState()).toMatchObject({ scope: SCOPE_A, page: PAGES.map })
  })

  it('設定是工作畫面時進班直接到工作畫面；改回地圖後再進班回到地圖', async () => {
    const db = await freshDatabase()
    const { store, enterClass } = storeOn(db)
    await saveEntryPage(db, SCOPE_A.accountId, 'work')
    expect(await enterClass(SCOPE_A)).toBe('work')
    expect(store.getState()).toMatchObject({ scope: SCOPE_A, page: PAGES.work })

    store.setCurrentClass(null)
    await saveEntryPage(db, SCOPE_A.accountId, 'map')
    expect(await enterClass(SCOPE_A)).toBe('map')
    expect(store.getState()).toMatchObject({ scope: SCOPE_A, page: PAGES.map })
  })

  it('依進班那個帳號的設定，不看別的帳號', async () => {
    const db = await freshDatabase()
    const { store, enterClass } = storeOn(db)
    await saveEntryPage(db, SCOPE_A.accountId, 'work')
    expect(await enterClass(SCOPE_B)).toBe('map')
    expect(store.getState()).toMatchObject({ scope: SCOPE_B, page: PAGES.map })
    expect(await enterClass(SCOPE_A)).toBe('work')
    expect(store.getState()).toMatchObject({ scope: SCOPE_A, page: PAGES.work })
  })

  it('先讀完設定才換班，換班與切頁之間不會先畫出地圖再跳走', async () => {
    const db = await freshDatabase()
    const { store, enterClass } = storeOn(db)
    await saveEntryPage(db, SCOPE_A.accountId, 'work')
    const seen = []
    store.subscribe(() => seen.push([store.getState().scope?.accountId ?? null, store.getState().page]))
    await enterClass(SCOPE_A)
    // 換班一次、切頁一次；換班那一刻頁面是預設的地圖（app-store 的規則），緊接著同一個呼叫裡切到工作畫面
    expect(seen.at(-1)).toEqual(['account-a', 'work'])
    expect(seen.filter(([account]) => account === 'account-a')).toHaveLength(2)
  })

  it('目前班級的形狀不對時照 app-store 的規則拒絕', async () => {
    const db = await freshDatabase()
    const { enterClass } = storeOn(db)
    await expect(enterClass({ accountId: '', classId: 'x' })).rejects.toThrow(TypeError)
  })
})
