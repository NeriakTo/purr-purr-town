import { randomUUID } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { appStore } from '../app/app-store.js'
import * as undo from '../ops/undo.js'
import { scope, testDatabase } from '../read/read-fixtures.test-helper.js'
import { CANCEL_ALREADY_SETTLED } from '../sender/cancellation.js'
import { withScopeLogin } from '../session/login-identity.js'
import {
  clearLocalClass, getClassState, getDraft, listNeedsAttention, listOperations, readLocalClassClear,
  saveAccountSetting, saveClassState, saveDraft, saveLocalLogin, saveNeedsAttention,
} from '../storage/queue-storage.js'

const draftId = 'village-history-restore'
let db
let refresh
let state
let restoreHistory

beforeAll(async () => {
  const subscribe = vi.spyOn(appStore, 'subscribe').mockImplementation(listener => { refresh = listener })
  ;({ restoreHistory } = await import('./history-restore.js'))
  subscribe.mockRestore()
})

beforeEach(async () => {
  db = await testDatabase()
  vi.spyOn(appStore, 'getState').mockImplementation(() => state)
  vi.spyOn(appStore, 'notifyDataChanged').mockImplementation(() => {})
})

afterEach(() => {
  state = {}
  vi.restoreAllMocks()
  db.close()
})

async function reselectClass() {
  const login = { accountId: scope.accountId, loggedInAt: Date.now(), expiresAt: new Date(Date.now() + 60_000).toISOString() }
  const oldScope = withScopeLogin({ ...scope }, login)
  await saveLocalLogin(db, login)
  await saveAccountSetting(db, scope.accountId, 'teacherPin', { status: 'unset' })
  await saveClassState(db, oldScope, { classSummary: { name: '測試班級' } })
  expect(await clearLocalClass(db, oldScope, await readLocalClassClear(db, oldScope))).toEqual({ kind: 'cleared' })
  const { clearGeneration } = await getClassState(db, scope)
  expect(clearGeneration).toBe(1)
  const current = withScopeLogin({ ...scope, clearGeneration }, login)
  await saveClassState(db, current, { classSummary: { name: '測試班級' }, clearedLocally: false })
  state = { db, login, dataVersion: 1, scope: current }
  return { oldScope, current, login }
}

async function seedCommittedAbandonment(current) {
  const operation = { ...current, op_id: randomUUID(), type: 'submission.set_status',
    payload: { task_id: '測試作業01', student_id: '測試01', status: 'on_time' } }
  const receipt = { op_id: operation.op_id, status: 'committed', changes: [], result: { noop: false } }
  await saveDraft(db, current, draftId, [operation])
  await saveNeedsAttention(db, current, operation, { reason: CANCEL_ALREADY_SETTLED, receipt })
  return { operation, receipt }
}

async function scan(attempt) {
  refresh()
  await vi.waitFor(() => expect(attempt).toHaveBeenCalledTimes(1))
  return attempt.mock.results[0].value
}

it('清除並重選後，村莊歷程放棄的原收據只以新代次補一筆復原', async () => {
  const { current, oldScope } = await reselectClass()
  const { operation, receipt } = await seedCommittedAbandonment(current)
  state.scope = oldScope
  expect(await restoreHistory({ db, scope: oldScope }, [operation], [{ kind: 'committed', receipt }]))
    .toMatchObject({ kind: 'storage_error', code: 'STALE_CLASS' })
  state.scope = current
  expect(await listOperations(db, current)).toEqual([])
  const attempt = vi.spyOn(undo, 'createUndoOperations')
  expect(await scan(attempt)).toMatchObject({ kind: 'created' })
  state = { ...state, dataVersion: 2 }
  refresh()
  expect(await getDraft(db, current, draftId)).toBeUndefined()
  expect(await listOperations(db, current)).toMatchObject([
    { type: 'op.undo', clearGeneration: current.clearGeneration, payload: { target_op_id: operation.op_id } },
  ])
  expect(attempt).toHaveBeenCalledTimes(1)
})

it('村莊歷程掃描後再清除，舊代次不能入列或寫回意圖', async () => {
  const { current } = await reselectClass()
  await seedCommittedAbandonment(current)
  const snapshot = await readLocalClassClear(db, current)
  const createUndo = undo.createUndoOperations
  const attempt = vi.spyOn(undo, 'createUndoOperations').mockImplementationOnce(async (...args) => {
    expect(await clearLocalClass(db, current, snapshot)).toEqual({ kind: 'cleared' })
    return createUndo(...args)
  })
  expect(await scan(attempt)).toMatchObject({ kind: 'storage_error', code: 'STALE_CLASS' })
  expect(await getClassState(db, current)).toMatchObject({ clearGeneration: 2, clearedLocally: true })
  expect(await listOperations(db, current)).toEqual([])
  expect(await listNeedsAttention(db, current)).toEqual([])
  expect(await getDraft(db, current, draftId)).toBeUndefined()
})

it('村莊歷程掃描後同帳重新登入，舊登入的復原由 STALE_LOGIN 擋下', async () => {
  const { current, login } = await reselectClass()
  const { operation } = await seedCommittedAbandonment(current)
  const createUndo = undo.createUndoOperations
  const attempt = vi.spyOn(undo, 'createUndoOperations').mockImplementationOnce(async (...args) => {
    await saveLocalLogin(db, { ...login, loggedInAt: login.loggedInAt + 1 })
    return createUndo(...args)
  })
  expect(await scan(attempt)).toMatchObject({ kind: 'storage_error', code: 'STALE_LOGIN' })
  expect(await listOperations(db, current)).toEqual([])
  expect(await getDraft(db, current, draftId)).toEqual([operation])
})
