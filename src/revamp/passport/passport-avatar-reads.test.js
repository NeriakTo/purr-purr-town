import { expect, test } from 'vitest'
import { checkinModel } from '../checkin/checkin-model.js'
import { readCheckin } from '../checkin/checkin-storage.js'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { buildPlaza } from '../plaza/plaza-model.js'
import { login, scope, testDatabase } from '../read/read-fixtures.test-helper.js'
import { readSeating } from '../seating/seating-write.js'
import { readShop } from '../shop/shop-data.js'
import { buildShop } from '../shop/shop-model.js'
import { createOperations, removeOperation, runStorageTransaction, saveClassState, saveLocalLogin } from '../storage/queue-storage.js'
import { OVERVIEW_STORES, readOverview, readOverviewInTransaction } from '../task-overview/task-overview-data.js'
import { historyExtraStores, loadHistoryGuards } from '../village-history/history-data.js'
import { readWealth } from '../wealth/wealth-data.js'
import { wealthModel } from '../wealth/wealth-model.js'
import { editFields, editPlan } from './passport-model.js'

const day = '2026-12-02'
const id = 'test-student'
const taskId = 'test-task'
const row = (entity, key, value) => ({ entity, key, value, rev: 1, basis_rev: 1 })
const student = row('student', { student_id: id }, { name: '測試01', seat_number: 1, avatar: 'v2:cat', enrollment_status: 'enrolled' })
const avatarOf = rows => rows.find(row => row.entity === 'student' && row.key.student_id === id).value.avatar

test('頭像欄位沿廣場、老師點收、座位與總覽歷史投影，商店財富等確認，任務計數維持', async () => {
  const db = await testDatabase()
  const write = rows => runStorageTransaction(db, ['confirmedRows', 'classState', 'localLogin'], 'readwrite',
    tx => applyReadRowsInTransaction(tx, scope, rows))
  try {
    await saveLocalLogin(db, { ...login, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() })
    await saveClassState(db, scope, { seenSeq: 1, readSyncedSeq: 1 })
    await write([
      student, row('task', { task_id: taskId }, { title: '測試作業', task_type: '作業', due_on: day, published_on: day }),
      row('submission', { task_id: taskId, student_id: id }, { status: 'on_time', assignment_active: true }),
      row('account', { student_id: id }, { balance: 0, total_earned: 0 }),
      row('seating', { class_id: scope.classId }, { rows: 2, cols: 2, seats: { '0_0': id } }),
    ])
    const original = await readOverview(db, scope)
    const normal = buildPlaza({ rows: original.rows, date: day })
    expect(original.overview.active[0].people).toMatchObject([{ id, name: '測試01', seat: 1, status: 'on_time' }])
    const fields = editFields(student.value)
    const plan = editPlan(id, fields, { ...fields, avatar: 'v2:fox' }, fields, [student])
    expect(plan.items).toHaveLength(1)
    const [item] = plan.items
    const [op] = await createOperations(db, scope, [{ type: item.type, payload: item.input, expect: { rev: 1 } }])
    for (const [projected, confirmed] of [['v2:fox', 'v2:cat'], ['v2:fox', 'v2:fox']]) {
      if (projected === confirmed) {
        await write([{ ...student, rev: 2, last_op_id: op.op_id, value: { ...student.value, avatar: projected } }])
        await removeOperation(db, scope, op.op_id)
      }
      const overview = await readOverview(db, scope)
      expect(avatarOf(overview.rows)).toBe(projected)
      expect(avatarOf(overview.confirmed)).toBe(confirmed)
      expect(overview.overview).toEqual(original.overview)
      const history = await runStorageTransaction(db, [...OVERVIEW_STORES, ...historyExtraStores], 'readonly', async tx => {
        const data = await readOverviewInTransaction(tx, scope)
        return { ...data, ...await loadHistoryGuards(tx, scope, data) }
      })
      expect(avatarOf(history.rows)).toBe(projected)
      expect(history.overview).toEqual(original.overview)
      expect(history.pendingPairs).toEqual([])
      const plaza = buildPlaza({ rows: overview.rows, date: day })
      expect(plaza.unassigned[0]).toMatchObject({ avatar: projected })
      expect(plaza.counts).toEqual(normal.counts)
      const checkin = await readCheckin(db, scope)
      expect(checkinModel(checkin.rows, taskId, day).people[0]).toMatchObject({ id, avatar: projected, status: 'on_time' })
      expect((await readSeating(db, scope)).students.get(id)?.avatar).toBe(projected)
      expect(buildShop((await readShop(db, scope)).confirmed).students[0].avatar).toBe(confirmed)
      expect(wealthModel(await readWealth(db, scope)).students[0].avatar).toBe(confirmed)
    }
  } finally {
    db.close()
  }
})
