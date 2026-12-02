import { afterEach, expect, it, vi } from 'vitest'
import { appStore } from '../../app/app-store.js'
import { enterClass } from '../../app/entry-page.js'
import { getLocalLogin } from '../../storage/queue-storage.js'
import { seedDemoClass } from '../demo/demo-class.js'
import { create, initialDemoEntry } from './demo-class.js'

vi.mock('../../app/app-store.js', () => ({
  appStore: {
    whenDatabaseReady: vi.fn(),
    getCurrentClass: vi.fn(),
    navigateTo: vi.fn(),
    notifyDataChanged: vi.fn(),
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
