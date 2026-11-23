import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'
import { createAppStore, DEFAULT_SYNC_INPUTS, PAGES } from './app-store.js'

const LOGIN = Object.freeze({
  accountId: 'account-a', teacherName: '測試老師', token: 'fake-token-for-tests', expiresAt: '2099-01-01T00:00:00.000Z',
  loginVia: 'direct', firstRelayedAt: null, requiresLogin: false, loggedInAt: 1,
})

function storeWithFreshDatabase() {
  const factory = new IDBFactory()
  const openDatabase = vi.fn(() => openQueueDatabase({ factory }))
  return { store: createAppStore({ openDatabase, report: vi.fn() }), openDatabase }
}

describe('入口狀態', () => {
  it('啟動時只開一次本機資料庫，讀到登入紀錄後就緒', async () => {
    const { store, openDatabase } = storeWithFreshDatabase()
    expect(store.getState().status).toBe('idle')
    const first = store.start()
    const second = store.start()
    expect(store.getState().status).toBe('loading')
    const db = await first
    expect(await second).toBe(db)
    expect(openDatabase).toHaveBeenCalledTimes(1)
    expect(store.getState()).toMatchObject({ status: 'ready', db, login: null, scope: null, page: PAGES.map })
  })

  it('資料庫開不起來時狀態是 error，等資料庫的呼叫端拿到同一個錯誤', async () => {
    const failure = new Error('blocked')
    const report = vi.fn()
    const store = createAppStore({ openDatabase: () => Promise.reject(failure), report })
    await expect(store.start()).rejects.toBe(failure)
    await expect(store.whenDatabaseReady()).rejects.toBe(failure)
    expect(store.getState()).toMatchObject({ status: 'error', error: failure, db: null })
    expect(report).toHaveBeenCalledWith('本機資料庫開啟失敗', failure)
  })

  it('資料變更通知會增加版號、通知訂閱者，並重讀登入紀錄', async () => {
    const { store } = storeWithFreshDatabase()
    const db = await store.start()
    const listener = vi.fn()
    const unsubscribe = store.subscribeDataChanged(listener)
    await saveLocalLogin(db, LOGIN)
    store.notifyDataChanged()
    expect(store.getState().dataVersion).toBe(1)
    expect(listener).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(store.getState().login).toEqual(LOGIN))
    unsubscribe()
    store.notifyDataChanged()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('設定目前班級：驗證形狀，換班時回到預設頁', () => {
    const { store } = storeWithFreshDatabase()
    store.navigateTo(PAGES.work)
    store.setCurrentClass({ accountId: 'account-a', classId: 'class-1' })
    expect(store.getState().scope).toEqual({ accountId: 'account-a', classId: 'class-1' })
    expect(store.getState().page).toBe(PAGES.map)
    expect(() => store.setCurrentClass({ accountId: '', classId: 'class-1' })).toThrow(TypeError)
    expect(() => store.setCurrentClass({ accountId: 'account-a' })).toThrow(TypeError)
    store.setCurrentClass(null)
    expect(store.getState().scope).toBeNull()
  })

  it('切換頁面只接受兩個頁面，狀態變了才通知', () => {
    const { store } = storeWithFreshDatabase()
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.getCurrentPage()).toBe(PAGES.map)
    store.navigateTo(PAGES.work)
    expect(store.getCurrentPage()).toBe(PAGES.work)
    store.navigateTo(PAGES.work)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(() => store.navigateTo('settings')).toThrow(TypeError)
  })

  it('同步摘要的注入值：預設沒有離線、0、0，只接受正確型別', () => {
    const { store } = storeWithFreshDatabase()
    expect(store.getState().syncInputs).toEqual(DEFAULT_SYNC_INPUTS)
    expect(DEFAULT_SYNC_INPUTS).toEqual({ offline: false, stuck: 0, wait: 0 })
    store.setSyncInputs({ offline: true, stuck: 2 })
    expect(store.getState().syncInputs).toEqual({ offline: true, stuck: 2, wait: 0 })
    expect(() => store.setSyncInputs({ offline: 'yes' })).toThrow(TypeError)
    expect(() => store.setSyncInputs({ wait: -1 })).toThrow(TypeError)
    expect(() => store.setSyncInputs({ stuck: 1.5 })).toThrow(TypeError)
    expect(() => store.setSyncInputs({ other: 1 })).toThrow(TypeError)
  })

  it('橫幅的「重新登入」預設不做任何事，可以換成別的動作', () => {
    const { store } = storeWithFreshDatabase()
    expect(() => store.getState().reloginAction()).not.toThrow()
    const action = vi.fn()
    store.setReloginAction(action)
    store.getState().reloginAction()
    expect(action).toHaveBeenCalledTimes(1)
    expect(() => store.setReloginAction('nope')).toThrow(TypeError)
  })
})
