import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import sample from '../../../../docs/revamp/frontend-queue/samples/read-state.json'
import { listConfirmedRowsByEntity } from '../../data/confirmed-data.js'
import { getClassState, getLocalLogin, openQueueDatabase } from '../../storage/queue-storage.js'
import { buildDemoLogin, DEMO_ROWS, DEMO_SCOPE, seedDemoClass } from './demo-class.js'

// 後端樣本裡每一種實體各取第一列當形狀的對照。
const sampleByEntity = new Map()
for (const row of sample.rows) if (!sampleByEntity.has(row.entity)) sampleByEntity.set(row.entity, row)

const keysOf = value => Object.keys(value).sort()
const rowsOf = entity => DEMO_ROWS.filter(row => row.entity === entity)
const AVATAR_KEYS = [
  'cat', 'fox', 'lion', 'rabbit', 'dog', 'bear', 'owl', 'giraffe', 'elephant', 'panda', 'koala', 'tiger', 'hamster',
  'cow', 'frog', 'chicken', 'unicorn', 'wolf', 'horse', 'zebra', 'hedgehog', 'otter', 'duck', 'eagle', 'deer',
]

describe('全站假資料：符合後端的實際形狀', () => {
  it('樣本裡有 17 種實體（對照組）', () => {
    expect(sampleByEntity.size).toBe(17)
  })

  it('每一列的 entity 都在 17 種之內，key 與 value 的鍵集合和樣本同一種實體相同', () => {
    expect(DEMO_ROWS.length).toBeGreaterThan(0)
    for (const row of DEMO_ROWS) {
      expect(keysOf(row), JSON.stringify(row.key)).toEqual(['entity', 'key', 'rev', 'value'])
      const reference = sampleByEntity.get(row.entity)
      expect(reference, row.entity).toBeDefined()
      expect(keysOf(row.key), `${row.entity} 的 key`).toEqual(keysOf(reference.key))
      expect(keysOf(row.value), `${row.entity} 的 value`).toEqual(keysOf(reference.value))
      expect(Number.isSafeInteger(row.rev) && row.rev > 0, `${row.entity} 的 rev`).toBe(true)
    }
  })

  it('有班級 1 列（班名「測試班」）、村民 25 列、帳戶 25 列，以及小隊', () => {
    expect(rowsOf('class')).toHaveLength(1)
    expect(rowsOf('class')[0].key).toEqual({ class_id: DEMO_SCOPE.classId })
    expect(rowsOf('class')[0].value.name).toBe('測試班')
    expect(rowsOf('student')).toHaveLength(25)
    expect(rowsOf('account')).toHaveLength(25)
    expect(rowsOf('group').map(row => row.key.group_key)).toEqual(['A', 'B', 'C', 'D', 'E', 'F'])
  })

  it('村民 25 位：姓名都是「測試」加兩位數字，座號不重複，頭像代號不重複', () => {
    const students = rowsOf('student').map(row => row.value)
    for (const student of students) expect(student.name).toMatch(/^測試\d{2}$/)
    expect(students.map(student => student.name)).toEqual(Array.from({ length: 25 }, (_, index) => `測試${String(index + 1).padStart(2, '0')}`))
    expect(new Set(students.map(student => student.seat_number)).size).toBe(25)
    expect(students.map(student => student.seat_number)).toEqual(Array.from({ length: 25 }, (_, index) => index + 1))
    expect(new Set(students.map(student => student.avatar)).size).toBe(25)
    expect(students.map(student => student.avatar)).toEqual(AVATAR_KEYS.map(key => `v2:${key}`))
  })

  it('每位村民屬於哪一隊照線框圖：每 4 人一隊 A 到 F，測試25 待分配；組長照線框圖', () => {
    const students = rowsOf('student')
    const groupOf = seat => students.find(row => row.value.seat_number === seat).value.group_key
    expect([1, 4, 5, 8, 9, 12, 13, 16, 17, 20, 21, 24].map(groupOf)).toEqual(['A', 'A', 'B', 'B', 'C', 'C', 'D', 'D', 'E', 'E', 'F', 'F'])
    expect(groupOf(25)).toBeNull()
    const idOf = seat => students.find(row => row.value.seat_number === seat).key.student_id
    expect(rowsOf('group').map(row => row.value.leader_student_id)).toEqual([1, 5, 9, 13, 17, 21].map(idOf))
  })

  it('每位村民都有帳戶列，測試01 的餘額是 1280', () => {
    const studentIds = rowsOf('student').map(row => row.key.student_id).sort()
    expect(rowsOf('account').map(row => row.key.student_id).sort()).toEqual(studentIds)
    const first = rowsOf('student').find(row => row.value.name === '測試01')
    expect(rowsOf('account').find(row => row.key.student_id === first.key.student_id).value.balance).toBe(1280)
  })

  it('登入紀錄照八個欄位，權杖一看就是假的，帳號和目前班級相同', () => {
    const login = buildDemoLogin(Date.UTC(2026, 10, 23))
    expect(keysOf(login)).toEqual(
      ['accountId', 'expiresAt', 'firstRelayedAt', 'loggedInAt', 'loginVia', 'requiresLogin', 'teacherName', 'token'],
    )
    expect(login.accountId).toBe(DEMO_SCOPE.accountId)
    expect(login.token).toMatch(/fake/)
    expect(Date.parse(login.expiresAt)).toBeGreaterThan(Date.UTC(2026, 10, 23))
  })

  it('寫進本機資料庫：登入紀錄、班級狀態與列都讀得回來', async () => {
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    await seedDemoClass(db, { now: Date.UTC(2026, 10, 23) })
    expect((await getLocalLogin(db)).accountId).toBe(DEMO_SCOPE.accountId)
    expect((await getClassState(db, DEMO_SCOPE)).notCreated).toBe(false)
    expect(await listConfirmedRowsByEntity(db, DEMO_SCOPE, 'student')).toHaveLength(25)
    expect((await listConfirmedRowsByEntity(db, DEMO_SCOPE, 'class'))[0].value.name).toBe('測試班')
  })
})

it('示範附加種子可讀到設定、有效及停用規則、商品與已指派職務', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await seedDemoClass(db, { now: Date.UTC(2026, 10, 15), withSettings: true })
    const rows = entity => listConfirmedRowsByEntity(db, DEMO_SCOPE, entity)
    expect((await rows('setting')).map(row => row.key.key)).toEqual(expect.arrayContaining(['ruleCategories', 'shopMeta', 'currency']))
    expect(await rows('rule')).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: expect.objectContaining({ disabled: false }) }),
      expect.objectContaining({ value: expect.objectContaining({ disabled: true }) }),
    ]))
    expect((await rows('product')).length).toBeGreaterThan(0)
    expect((await rows('job')).some(row => !row.value.disabled && row.value.assignee_ids.length)).toBe(true)
  } finally {
    db.close()
  }
})

it('一般示範班有部份入座和預設物件，基礎測試資料沒有座位種子', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    const now = Date.UTC(2026, 10, 15)
    const rows = () => listConfirmedRowsByEntity(db, DEMO_SCOPE, 'seating')
    await seedDemoClass(db, { now })
    expect(await rows()).toEqual([])
    await seedDemoClass(db, { now, withSettings: true, withSeating: true })
    const [row] = await rows()
    expect(row).toMatchObject({ key: { class_id: DEMO_SCOPE.classId }, rev: 1, value: { rows: 6, cols: 8, view: 'teacher' } })
    expect(Object.values(row.value.seats)).toHaveLength(18)
    expect(Object.values(row.value.objects)).toContain('door')
  } finally {
    db.close()
  }
})
