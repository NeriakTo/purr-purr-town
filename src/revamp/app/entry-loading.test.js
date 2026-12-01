import { expect, it, vi } from 'vitest'
import { createEnterClass } from './entry-page.js'
import { createAppStore } from './app-store.js'

const A = { accountId: 'a', classId: 'a' }
const B = { accountId: 'a', classId: 'b' }

async function setup() {
  let login = { accountId: 'a' }
  const store = createAppStore({ openDatabase: async () => ({}), readLogin: async () => login })
  await store.start()
  const reads = []
  const authorize = vi.fn(async () => true)
  const enter = createEnterClass({
    whenDatabaseReady: store.whenDatabaseReady,
    setCurrentClass: store.setCurrentClass,
    navigateTo: store.navigateTo,
    entryWait: store.entryWait,
    readPage: () => {
      const read = Promise.withResolvers()
      reads.push(read)
      return read.promise
    },
    authorize,
  })
  return { store, enter, reads, authorize, changeLogin(next) { login = next; store.notifyDataChanged() } }
}

it('新讀取擁有等待，舊結果不得開 PIN、換班或結束新等待', async () => {
  const { store, enter, reads, authorize } = await setup()
  const older = enter(A)
  await Promise.resolve()
  const newer = enter(B)
  await Promise.resolve()
  expect(store.getState().enteringClass).toBe(true)
  reads[0].resolve('map')
  await expect(older).resolves.toBeNull()
  expect(store.getState().enteringClass).toBe(true)
  expect(authorize).not.toHaveBeenCalled()
  authorize.mockImplementationOnce(() => {
    expect(store.getState().enteringClass).toBe(false)
    return true
  })
  reads[1].resolve('work')
  await expect(newer).resolves.toBe('work')
  expect(store.getState()).toMatchObject({ scope: B, page: 'work', enteringClass: false })
})

it('讀取拒絕、離班、帳號改變與晚到 PIN 結果都不提交班級', async () => {
  const { store, enter, reads, authorize, changeLogin } = await setup()
  const failed = enter(A)
  await Promise.resolve()
  reads[0].reject(new Error('測試01'))
  await expect(failed).rejects.toThrow('測試01')
  expect(store.getState().enteringClass).toBe(false)

  const leaving = enter(A)
  await Promise.resolve()
  store.setCurrentClass(null)
  expect(store.getState().enteringClass).toBe(false)
  reads[1].resolve('map')
  await expect(leaving).resolves.toBeNull()

  const changed = enter(A)
  await Promise.resolve()
  changeLogin({ accountId: 'b' })
  await Promise.resolve()
  expect(store.getState().enteringClass).toBe(false)
  reads[2].resolve('map')
  await expect(changed).resolves.toBeNull()
  expect(authorize).not.toHaveBeenCalled()

  const pin = Promise.withResolvers()
  authorize.mockReturnValueOnce(pin.promise)
  const entering = enter({ ...B, accountId: 'b' })
  await Promise.resolve()
  reads[3].resolve('work')
  await Promise.resolve()
  expect(store.getState().enteringClass).toBe(false)
  expect(authorize).toHaveBeenCalledTimes(1)
  store.setCurrentClass(null)
  pin.resolve(true)
  await expect(entering).resolves.toBeNull()
  expect(store.getState().scope).toBeNull()
})
