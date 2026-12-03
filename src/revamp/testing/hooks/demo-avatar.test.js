import { afterEach, expect, test, vi } from 'vitest'
import { listConfirmedRows } from '../../data/confirmed-data.js'
import { addVillagerWithAvatar } from '../../plaza/add-villager-avatar.js'
import { testDatabase } from '../../read/read-fixtures.test-helper.js'
import { withScopeLogin } from '../../session/login-identity.js'
import {
  clearLocalClass, getClassState, getLocalLogin, listNeedsAttention, listOperations, readLocalClassClear, saveClassState,
} from '../../storage/queue-storage.js'
import { DEMO_SCOPE, seedDemoClass } from '../demo/demo-class.js'
import { observeDemoCancellation } from './demo-class.js'

vi.mock('../../app/app-store.js', () => ({
  appStore: {
    notifyDataChanged: vi.fn(),
    subscribeDataChanged: vi.fn(() => () => {}),
  },
}))
vi.mock('../../app/entry-page.js', () => ({ enterClass: vi.fn() }))
vi.mock('../../pin/pin-gate.js', () => ({ enableDemoPin: vi.fn() }))
vi.mock('../../student-mode/student-mode-session.js', () => ({ readMode: async () => ({ usable: false }) }))

afterEach(() => vi.unstubAllGlobals())

test('舊示範結算晚於清除時，不能結算新代次的新增與頭像', async () => {
  vi.stubGlobal('location', { search: '?demo=1' })
  const db = await testDatabase()
  const observers = []
  const options = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }
  try {
    await seedDemoClass(db, { now: Date.now(), withSettings: true })
    const login = await getLocalLogin(db)
    const oldScope = withScopeLogin({ ...DEMO_SCOPE, clearGeneration: 0 }, login)
    const old = await addVillagerWithAvatar(db, oldScope, { name: '測試26', seat_number: 26 }, options)
    expect(old.kind).toBe('created')
    expect(old.operations).toHaveLength(2)
    const snapshot = await readLocalClassClear(db, oldScope)
    const clearing = clearLocalClass(db, oldScope, snapshot)
    observers.push(observeDemoCancellation(db, oldScope))
    expect(await clearing).toEqual({ kind: 'cleared' })
    expect(await listConfirmedRows(db, oldScope)).toEqual([])
    expect(await listOperations(db, oldScope)).toEqual([])
    expect(await listNeedsAttention(db, oldScope)).toEqual([])

    const { clearGeneration } = await getClassState(db, DEMO_SCOPE)
    const scope = withScopeLogin({ ...DEMO_SCOPE, clearGeneration }, login)
    await saveClassState(db, scope, { clearedLocally: false })
    const added = await addVillagerWithAvatar(db, scope, { name: '測試27', seat_number: 27 }, options)
    const [create, avatar] = added.operations
    observers.push(observeDemoCancellation(db, oldScope))
    expect(await listConfirmedRows(db, scope)).toEqual([])
    expect(await listOperations(db, scope)).toMatchObject([create, avatar])

    observers.push(observeDemoCancellation(db, scope))
    expect(await listConfirmedRows(db, scope)).toMatchObject([
      { entity: 'account', last_op_id: create.op_id, value: { balance: 0 } },
      { entity: 'student', last_op_id: avatar.op_id, value: { seat_number: 27, avatar: avatar.payload.avatar } },
    ])
    expect(await listOperations(db, scope)).toEqual([])
    expect(await listNeedsAttention(db, scope)).toEqual([])
  } finally {
    observers.forEach(stop => stop?.())
    db.close()
  }
})
