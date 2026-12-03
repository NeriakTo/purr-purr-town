import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import 'fake-indexeddb/auto'
import { AVATAR_KEYS } from '../avatar/catalog.js'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { projectors } from '../ops/index.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { openQueueDatabase, listOperations, runStorageTransaction, saveLocalLogin, requestResult } from '../storage/queue-storage.js'

const scope = { accountId: 'test-account', classId: 'test-class' }
const otherScope = { ...scope, classId: 'other-class' }
const options = { randomUUID, now: Date.now }
let db
const add = async (seat, overrides) => {
  const { addVillagerWithAvatar } = await import('./add-villager-avatar.js')
  return addVillagerWithAvatar(db, scope, { name: '測試' + seat, seat_number: seat }, { ...options, ...overrides })
}
const seed = (scope, rows) => runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
  applyReadRowsInTransaction(tx, scope, rows))
const row = (number, avatar, enrollment_status = 'enrolled') => ({
  entity: 'student', key: { student_id: 'student-' + number }, rev: 1,
  value: { name: '測試' + number, seat_number: number, avatar, enrollment_status },
})

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, { accountId: scope.accountId })
  vi.spyOn(Math, 'random').mockReturnValue(0)
})
afterEach(() => {
  db.close()
  vi.restoreAllMocks()
})

it('最後可用鍵跨班空值與無效列不占，第 51 位才從全圖庫抽，暫列和帳戶用同一 ID', async () => {
  const last = 'v2:' + AVATAR_KEYS.at(-1)
  await seed(scope, [...AVATAR_KEYS.slice(0, -1).map((key, index) => row(index + 1, 'v2:' + key)),
    row(70, last, 'transferred'), row(71, last, 'archived')])
  await seed(otherScope, [row(1, last)])
  const first = await add(50)
  const second = await add(51)
  expect(first.kind).toBe('created')
  expect(second.kind).toBe('created')
  const [created, avatar, next, nextAvatar] = await listOperations(db, scope)
  expect(created.expect).toBeUndefined()
  expect(created.payload).not.toHaveProperty('avatar')
  expect(avatar).toMatchObject({ batch_id: created.batch_id, client_seq: created.client_seq + 1,
    payload: { student_id: created.payload.student_id, avatar: last }, expect: { after_op: created.op_id } })
  expect(nextAvatar).toMatchObject({ payload: { student_id: next.payload.student_id, avatar: 'v2:' + AVATAR_KEYS[0] } })
  const { rows } = await readProjectedRows(db, scope, projectors)
  expect(rows.filter(row => row.key.student_id === created.payload.student_id)).toMatchObject([
    { entity: 'student', value: { avatar: last } }, { entity: 'account', value: { balance: 0 } },
  ])
})

it('第二筆寫入故障會回滾新增、版次索引及計數', async () => {
  let issued = 0
  const result = await add(1, { randomUUID: () => {
    if (++issued === 3) throw new DOMException('測試第二筆操作故障', 'QuotaExceededError')
    return randomUUID()
  } })
  expect(issued).toBe(3)
  expect(result.kind).toBe('storage_error')
  for (const name of ['queuedOps', 'queuedTargets', 'queueCounters']) {
    expect(await runStorageTransaction(db, name, 'readonly', tx => requestResult(tx.objectStore(name).getAll()))).toEqual([])
  }
})

it('同份快取並行新增會看到對方待送，保留原小隊及不同頭像', async () => {
  await seed(scope, [{ entity: 'group', key: { group_key: 'A' }, rev: 1, value: { name: '測試小隊' } }])
  const { addVillagerWithAvatar } = await import('./add-villager-avatar.js')
  const results = await Promise.all([
    add(1), addVillagerWithAvatar(db, scope, { name: '測試02', seat_number: 2, group_key: 'A' }, options),
  ])
  expect(results.map(result => result.kind)).toEqual(['created', 'created'])
  const queue = await listOperations(db, scope)
  expect(queue).toHaveLength(4)
  expect(queue.find(op => op.payload.seat_number === 2).payload.group_key).toBe('A')
  expect(new Set(queue.filter(op => op.type === 'student.update_profile').map(op => op.payload.avatar)).size).toBe(2)
})
