// 已確認資料的整班讀取用到全域的 IDBKeyRange，照既有測試的做法由 fake-indexeddb 補上。
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { listConfirmedRowsByEntity } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { createOperations, openQueueDatabase } from '../storage/queue-storage.js'
import { DEMO_SCOPE, seedDemoClass } from '../testing/demo/demo-class.js'
import { createAppStore } from './app-store.js'
import { createDataAccess } from './data-access.js'

const NOW = Date.UTC(2026, 10, 23, 1)

async function demoStore() {
  const factory = new IDBFactory()
  const store = createAppStore({ openDatabase: () => openQueueDatabase({ factory }), report: vi.fn() })
  const db = await store.start()
  await seedDemoClass(db, { now: NOW })
  store.setCurrentClass(DEMO_SCOPE)
  for (const offset of [2_000, 1_000]) {
    await createOperations(db, DEMO_SCOPE, [{ type: '測試改名', payload: { student_id: 'missing', name: '測試99' } }], { now: () => NOW - offset })
  }
  return { store, db }
}

describe('畫面讀資料的入口', () => {
  it('取得目前的 scope', async () => {
    const { store } = await demoStore()
    expect(createDataAccess(store).getCurrentScope()).toEqual(DEMO_SCOPE)
  })

  it('讀整班預估的結果，和直接呼叫 readProjectedRows(db, scope, {}) 深度相等', async () => {
    const { store, db } = await demoStore()
    const result = await createDataAccess(store).readProjected()
    expect(result.unprojectedOperations).toHaveLength(2)
    expect(result).toEqual(await readProjectedRows(db, DEMO_SCOPE, {}))
  })

  it('預估函式的對照表由呼叫端傳入，原樣交給引用的介面', async () => {
    const { store, db } = await demoStore()
    const projectors = {
      測試改名: ({ payload }) => [{ entity: 'student', key: { student_id: payload.student_id }, value: { name: payload.name } }],
    }
    const result = await createDataAccess(store).readProjected(projectors)
    expect(result.unprojectedOperations).toEqual([])
    expect(result).toEqual(await readProjectedRows(db, DEMO_SCOPE, projectors))
  })

  it('依實體讀的結果，和 listConfirmedRowsByEntity 深度相等', async () => {
    const { store, db } = await demoStore()
    const access = createDataAccess(store)
    for (const entity of ['class', 'student', 'group', 'account']) {
      const rows = await access.readEntity(entity)
      expect(rows.length, entity).toBeGreaterThan(0)
      expect(rows, entity).toEqual(await listConfirmedRowsByEntity(db, DEMO_SCOPE, entity))
    }
  })

  it('沒有目前班級時，讀取被拒絕並說明原因', async () => {
    const { store } = await demoStore()
    store.setCurrentClass(null)
    const access = createDataAccess(store)
    expect(access.getCurrentScope()).toBeNull()
    await expect(access.readProjected()).rejects.toMatchObject({ code: 'NO_CURRENT_CLASS' })
    await expect(access.readEntity('student')).rejects.toMatchObject({ code: 'NO_CURRENT_CLASS' })
  })

  it('提供「資料可能變了」的訂閱與通知', async () => {
    const { store } = await demoStore()
    const access = createDataAccess(store)
    const listener = vi.fn()
    const unsubscribe = access.subscribeDataChanged(listener)
    access.notifyDataChanged()
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    access.notifyDataChanged()
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
