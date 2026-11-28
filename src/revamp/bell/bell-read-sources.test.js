import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { buildPlaza } from '../plaza/plaza-model.js'
import { SEVEN_DAYS_MS } from '../status/sync-rules.js'
import { readSyncSummary } from '../status/sync-summary.js'
import {
  createOperations, listOperations, openQueueDatabase, saveLocalLogin, saveNeedsAttention, updateOperation,
} from '../storage/queue-storage.js'
import { buildBellModel } from './bell-model.js'

const scope = { accountId: 'teacher', classId: 'room' }
const date = '2026-11-15'
const now = Date.parse(date + 'T09:00:00+08:00')

function login(expiresAt) {
  return {
    accountId: scope.accountId, teacherName: '測試老師', token: 'fake-token-for-tests',
    expiresAt: new Date(expiresAt).toISOString(), loginVia: 'direct', firstRelayedAt: null,
    requiresLogin: false, loggedInAt: now - 60_000,
  }
}

describe('鈴鐺的既有唯讀來源樣本', () => {
  it('需要處理用成組則數，到期讀布林，精確筆數由本班佇列算', async () => {
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    try {
      await saveLocalLogin(db, login(now + 60_000))
      const statuses = [
        ['queued', SEVEN_DAYS_MS], ['paused', SEVEN_DAYS_MS + 1],
        ['queued', 0], ['paused', 0],
      ]
      const operations = []
      for (const [status, age] of statuses) {
        const [operation] = await createOperations(db, scope, [{ type: '測試操作', payload: {} }], { now: () => now - age })
        await updateOperation(db, scope, operation.op_id, { status })
        operations.push(operation)
      }
      const [first, second] = operations
      await saveNeedsAttention(db, scope, first, { reason: 'STALE_STATE' })
      await saveNeedsAttention(db, scope, { ...second, expect: { after_op: first.op_id } }, { reason: 'STALE_STATE' })
      const describeTargets = () => ({ targets: [] })
      const before = await readSyncSummary(db, scope, { now, describeTargets })
      expect(before).toMatchObject({ issues: 1, login: false, pause: true, stuck: 0, q: 4 })
      await saveLocalLogin(db, login(now - 1))
      const expired = await readSyncSummary(db, scope, { now, describeTargets, offline: true })
      const queuedOps = await listOperations(db, scope)
      expect(buildBellModel(scope, { ...expired, operations: queuedOps, now })).toMatchObject({
        total: 4,
        rows: [
          { kind: 'attention', text: '有 1 則沒有送成，要你決定' },
          { kind: 'login', disabled: true },
          { kind: 'pause', text: '同步暫停，卡在 2 筆' },
          { kind: 'aged', text: '有 1 筆放了超過 7 天還沒送出' },
        ],
      })
    } finally {
      db.close()
    }
  })

  it('學生點收以作業與學生配對去重，小野不計入廣場現有待確認', () => {
    const proposal = (task_id, student_id, proposed_status = 'on_time') => ({
      entity: 'submission_proposal', key: { task_id, student_id }, value: { proposed_status },
    })
    const pending = (task_id, student_id) => ({
      entity: 'confirmation',
      value: { kind: 'leader_proposal', status: 'pending', task_id, student_id },
    })
    const rows = [
      proposal('task-1', 'student-1'), pending('task-1', 'student-1'),
      pending('task-2', 'student-1'), pending('task-2', 'student-1'),
      proposal('task-1', 'student-2', null), pending('task-1', 'student-2'),
      { entity: 'confirmation', value: { kind: 'agent_held', status: 'pending' } },
    ]
    const { counts } = buildPlaza({ rows, date })
    expect(counts.toConfirm).toBe(2)
    expect(buildBellModel(scope, { student: counts.toConfirm })).toMatchObject({
      total: 2, rows: [{ kind: 'student', text: '學生點收 2 則等你確認' }],
    })
  })
})
