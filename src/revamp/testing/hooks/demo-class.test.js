import { afterEach, expect, it, vi } from 'vitest'
import { appStore } from '../../app/app-store.js'
import { enterClass } from '../../app/entry-page.js'
import { listConfirmedRows } from '../../data/confirmed-data.js'
import { createOperation } from '../../ops/index.js'
import { testDatabase } from '../../read/read-fixtures.test-helper.js'
import { clearLocalClass, getClassState, getLocalLogin, listOperations, readLocalClassClear,
  saveClassState } from '../../storage/queue-storage.js'
import { DEMO_SCOPE, seedDemoClass } from '../demo/demo-class.js'
import { create, initialDemoEntry, observeDemoCancellation } from './demo-class.js'

vi.mock('../../app/app-store.js', () => ({
  appStore: {
    whenDatabaseReady: vi.fn(),
    getCurrentClass: vi.fn(),
    navigateTo: vi.fn(),
    notifyDataChanged: vi.fn(),
    subscribeDataChanged: vi.fn(() => () => {}),
  },
}))
vi.mock('../../app/entry-page.js', () => ({ enterClass: vi.fn() }))
vi.mock('../../pin/pin-gate.js', () => ({ enableDemoPin: vi.fn() }))
vi.mock('../../student-mode/student-mode-session.js', () => ({ readMode: async () => ({ usable: false }) }))
vi.mock('../../storage/queue-storage.js', async importOriginal => ({
  ...await importOriginal(),
  getLocalLogin: vi.fn(),
}))
vi.mock('../demo/demo-class.js', async importOriginal => ({
  ...await importOriginal(),
  seedDemoClass: vi.fn(),
}))

afterEach(() => vi.unstubAllGlobals())

it('示範自動進班尚在換帳時，手動 enter 完成後切工作頁不會再被導回地圖', async () => {
  vi.stubGlobal('location', { search: '?demo=1' })
  vi.stubGlobal('__pptTestSkipDefaultDemoTasks', true)
  const firstSeed = Promise.withResolvers()
  const release = Promise.withResolvers()
  appStore.whenDatabaseReady.mockResolvedValue({})
  getLocalLogin.mockResolvedValue(undefined)
  seedDemoClass.mockImplementationOnce(() => {
    firstSeed.resolve()
    return release.promise
  }).mockResolvedValue(undefined)
  let page
  appStore.navigateTo.mockImplementation(next => { page = next })
  enterClass.mockImplementation(() => appStore.navigateTo('map'))

  const demo = create()
  await firstSeed.promise
  const explicit = demo.enter().then(() => appStore.navigateTo('work'))
  // 讓未等待冷開的 enter 走完其微任務，再釋放冷開換帳。
  await new Promise(resolve => setImmediate(resolve))
  release.resolve()
  await Promise.all([initialDemoEntry, explicit])
  expect(page).toBe('work')
})

it('清除先提交時，晚到的示範結算不會復活舊村民或結算新代次', async () => {
  vi.stubGlobal('location', { search: '?demo=1' })
  const db = await testDatabase()
  const demo = await vi.importActual('../demo/demo-class.js')
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const stops = []
  const options = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }
  try {
    await demo.seedDemoClass(db, { now: Date.now(), withSettings: true })
    const old = await createOperation(db, DEMO_SCOPE, 'student.add', { seat_number: 26, name: '測試26' }, options)
    expect(old.kind).toBe('created')
    const snapshot = await readLocalClassClear(db, DEMO_SCOPE)
    const clearing = clearLocalClass(db, DEMO_SCOPE, snapshot)
    stops.push(observeDemoCancellation(db, DEMO_SCOPE))
    expect(await clearing).toEqual({ kind: 'cleared' })
    expect(await listConfirmedRows(db, DEMO_SCOPE)).toEqual([])
    expect(await listOperations(db, DEMO_SCOPE)).toEqual([])

    const { clearGeneration } = await getClassState(db, DEMO_SCOPE)
    const current = { ...DEMO_SCOPE, clearGeneration }
    await saveClassState(db, current, { clearedLocally: false })
    const newAdd = await createOperation(db, current, 'student.add', { seat_number: 27, name: '測試27' }, options)
    expect(newAdd.kind).toBe('created')
    stops.push(observeDemoCancellation(db, DEMO_SCOPE))
    expect(await listConfirmedRows(db, current)).toEqual([])
    expect(await listOperations(db, current)).toMatchObject([{ op_id: newAdd.operation.op_id }])
    await new Promise(resolve => setImmediate(resolve))
    expect(errors).not.toHaveBeenCalled()

    stops.push(observeDemoCancellation(db, current))
    expect(await listConfirmedRows(db, current)).toMatchObject([
      { entity: 'account', last_op_id: newAdd.operation.op_id, value: { balance: 0, total_earned: 0 } },
      { entity: 'student', last_op_id: newAdd.operation.op_id, value: { seat_number: 27, name: '測試27' } },
    ])
    expect(await listOperations(db, current)).toEqual([])
    expect(errors).not.toHaveBeenCalled()
  } finally {
    stops.forEach(stop => stop?.())
    errors.mockRestore()
    db.close()
  }
})
