import { parseAvatarKey } from '../../avatar/catalog.js'
import { appStore } from '../../app/app-store.js'
import { enterClass } from '../../app/entry-page.js'
import { enableDemoPin } from '../../pin/pin-gate.js'
import {
  applyReadRowsInTransaction, applyReceiptInTransaction, listConfirmedRowsByEntityInTransaction, RECEIPT_APPLY_STORES,
} from '../../data/confirmed-data.js'
import { SET_CORRECTION_DUE, REDO_CORRECTION } from '../../ops/correction.definitions.js'
import { projectors } from '../../ops/index.js'
import { observeSettlement, SETTLE_STORES } from '../../sender/sender-storage.js'
import { sameWorkspace } from '../../session/login-identity.js'
import {
  createOperations, getClassState, getClassStateInTransaction, getLocalLogin, getLocalLoginInTransaction, listOperations, listOperationsInTransaction,
  removeOperationInTransaction, runStorageTransaction,
  saveLocalLogin, saveNeedsAttention, saveNeedsAttentionInTransaction, updateOperation,
} from '../../storage/queue-storage.js'
import { sameScope, todayTasks } from '../../student-mode/student-mode-model.js'
import { readMode } from '../../student-mode/student-mode-session.js'
import { demoClassId, DEMO_REVIEW_SCOPE, DEMO_ROWS, DEMO_SCOPE, seedDemoClass, studentIdOf } from '../demo/demo-class.js'
import { seedDemoComments } from '../demo/demo-comments.js'
import { demoLegacyStores, seedDemoLegacyEffect, settleDemoLegacyEffect } from '../demo/demo-legacy-effect.js'
import { reviewDeviceDay, seedDemoReview } from '../demo/demo-review.js'
import { seedDemoTaskOverview } from '../demo/demo-task-overview.js'
import { seedDemoVillageHistory } from '../demo/demo-village-history.js'
import { enterLoadingDemo, seedDemoProjection } from '../demo/demo-v33.js'
import { buildTaskRows } from './work-page.js'

// 測試入口：寫入假資料班級並進入該班，建立待送、需要處理，把待送標成暫停，把登入紀錄改成到期。
// 寫進真的本機資料庫，畫面走真的讀取路徑；每次寫完發一次資料變更通知。
// 測試建置開頁時網址帶 ?demo=1，就自動寫入假資料班級並進入該班。
export const name = 'demoClass'
export let initialDemoEntry

const TEST_OPERATION_TYPE = '測試用操作'
const demoEnabled = () => new URLSearchParams(globalThis.location?.search).get('demo') === '1'

function requireCount(count) {
  if (!Number.isSafeInteger(count) || count < 1) throw new TypeError('筆數要是正整數')
}

async function enter({ taskOverview = false, villageHistory = false, legacyEffect = false,
  comments = false, projection = false, today = false } = {}) {
  const db = await appStore.whenDatabaseReady()
  const previousLogin = await getLocalLogin(db)
  const demo = demoEnabled()
  const scope = await seedDemoClass(db, { now: Date.now(), withSettings: demo, withSeating: demo, withSchoolCommentClass: demo })
  if (demo && today) await seedDemoToday(db, true)
  if (demo && taskOverview) await seedDemoTaskOverview(db, Date.now())
  if (demo && villageHistory) await seedDemoVillageHistory(db, Date.now())
  if (demo && legacyEffect) await seedDemoLegacyEffect(db, Date.now())
  if (demo && comments) await seedDemoComments(db, Date.now())
  if (demo && projection) await seedDemoProjection(db, Date.now())
  await appStore.notifyDataChanged()
  if (demoEnabled()) {
    enableDemoPin(DEMO_SCOPE.accountId)
    const current = appStore.getCurrentClass()
    if (previousLogin?.accountId !== DEMO_SCOPE.accountId ||
        current?.classId !== DEMO_SCOPE.classId || current.accountId !== DEMO_SCOPE.accountId) {
      await enterClass({ ...(scope ?? DEMO_SCOPE), classroomName: '測試班' })
    }
    if (projection) appStore.navigateTo('work')
  } else {
    appStore.setCurrentClass(scope ?? DEMO_SCOPE)
  }
  return DEMO_SCOPE
}

// ageMs：建立時間往前推多少毫秒（驗「有待送放超過 7 天」用）。
async function createPending(count = 1, { ageMs = 0 } = {}) {
  requireCount(count)
  const db = await appStore.whenDatabaseReady()
  const createdAt = Date.now() - ageMs
  const inputs = Array.from({ length: count }, (_, index) => ({ type: TEST_OPERATION_TYPE, payload: { index } }))
  const saved = await createOperations(db, DEMO_SCOPE, inputs, { now: () => createdAt })
  appStore.notifyDataChanged()
  return saved.map(operation => operation.op_id)
}

// 「需要處理」的原操作不在待送清單裡（送出端把它移出清單時才記這一筆），這裡直接造一筆同班的原操作。
async function createNeedsAttention(count = 1) {
  requireCount(count)
  const db = await appStore.whenDatabaseReady()
  const now = Date.now()
  for (let index = 0; index < count; index++) {
    const operation = {
      ...DEMO_SCOPE, op_id: globalThis.crypto.randomUUID(), v: 1, batch_id: null, client_seq: 0, createdAt: now,
      client_time: new Date(now).toISOString(), type: TEST_OPERATION_TYPE, payload: { index }, status: 'queued',
    }
    await saveNeedsAttention(db, DEMO_SCOPE, operation, {
      reason: 'TEST_REJECTED', code: 'TEST_REJECTED', programmerError: false, level: 'receipt', via: 'direct', movedAt: now,
    })
  }
  appStore.notifyDataChanged()
}

// 把最前面一筆待送標成暫停；沒有待送時先建一筆。
async function pauseOnePending() {
  const db = await appStore.whenDatabaseReady()
  let [first] = await listOperations(db, DEMO_SCOPE)
  if (!first) {
    await createPending(1)
    ;[first] = await listOperations(db, DEMO_SCOPE)
  }
  await updateOperation(db, DEMO_SCOPE, first.op_id, { status: 'paused' })
  appStore.notifyDataChanged()
  return first.op_id
}

async function expireLogin() {
  const db = await appStore.whenDatabaseReady()
  const login = await getLocalLogin(db)
  if (!login) throw new Error('本機沒有登入紀錄，先呼叫 enter()')
  await saveLocalLogin(db, { ...login, expiresAt: new Date(Date.now() - 60_000).toISOString() })
  appStore.notifyDataChanged()
}

async function enterReview() {
  const db = await appStore.whenDatabaseReady()
  const now = Date.now()
  if (!await seedDemoReview(db, { now })) return
  await appStore.notifyDataChanged()
  enableDemoPin(DEMO_REVIEW_SCOPE.accountId)
  if (!await enterClass({ ...DEMO_REVIEW_SCOPE, classroomName: '測試班' })) return

  let day = reviewDeviceDay(now)
  const timer = setInterval(() => {
    if (appStore.getCurrentClass()?.classId !== DEMO_REVIEW_SCOPE.classId) {
      clearInterval(timer)
      return
    }
    const now = Date.now()
    const nextDay = reviewDeviceDay(now)
    if (nextDay === day) return
    seedDemoReview(db, { now, refresh: true }).then(ready => {
      if (!ready) {
        clearInterval(timer)
        return
      }
      day = nextDay
      appStore.notifyDataChanged()
    }).catch(reportDemoError)
  }, 60_000)
}

function reportDemoError(error) {
  console.error('寫入假資料班級失敗', error)
}

export function observeDemoCancellation(db, scope) {
  if (!db || !scope || !demoEnabled()) return undefined
  const scenario = new URLSearchParams(globalThis.location?.search).get('scenario')
  const stores = [...new Set([...SETTLE_STORES, ...RECEIPT_APPLY_STORES,
    ...(scenario === 'legacy-effect' ? demoLegacyStores : [])])]

  async function settle() {
    const changed = await runStorageTransaction(db, stores, 'readwrite', async tx => {
      const login = await getLocalLoginInTransaction(tx)
      const originalClass = demoClassId(login)
      if (login?.accountId !== scope.accountId || !originalClass) return false
      const operations = await listOperationsInTransaction(tx, scope)
      const cancellations = originalClass === scope.classId
        ? operations.filter(op => op.status === 'cancelling' && op.cancelSource === 'teacher') : []
      // 假權杖不會啟動送出器。示範班只結案老師已標記放棄的原筆。
      for (const { op_id } of cancellations) {
        await removeOperationInTransaction(tx, scope, op_id)
        await observeSettlement(tx, scope, op_id, 'cancelled', 'OK', undefined, false)
      }
      const settled = scope.classId === DEMO_SCOPE.classId && scope.accountId === DEMO_SCOPE.accountId &&
        !scenario
        ? await settleDemoCorrections(tx, scope, operations) : false
      const legacy = scenario === 'legacy-effect' && await settleDemoLegacyEffect(tx, scope, operations)
      const added = !scenario &&
        (!scope.login || sameWorkspace(scope.login, login)) && await settleDemoRoster(tx, scope, operations)
      return cancellations.length > 0 || settled || legacy || added
    })
    if (changed) appStore.notifyDataChanged()
  }

  const refresh = () => { void settle().catch(reportDemoError) }
  refresh()
  return appStore.subscribeDataChanged(refresh)
}

async function settleDemoRoster(tx, scope, operations) {
  const eligible = operations.filter(op => op.status === 'queued' && (op.type === 'student.add' ||
    (op.type === 'student.update_profile' && parseAvatarKey(op.payload.avatar))))
  if (!eligible.length) return false
  const state = await getClassStateInTransaction(tx, scope)
  if (state.clearedLocally || (state.clearGeneration ?? 0) !== (scope.clearGeneration ?? 0)) return false
  let sequence = Math.max(state.appliedSeq, state.seenSeq)
  for (const operation of eligible) {
    const profile = operation.type === 'student.update_profile'
    const { student_id } = operation.payload
    const student = profile && (await listConfirmedRowsByEntityInTransaction(tx, scope, 'student'))
      .find(row => row.key.student_id === student_id)
    const expected = operation.expect
    const matched = student && (expected?.after_op ? student.last_op_id === expected.after_op : student.rev === expected?.rev)
    if (profile && !matched) {
      const code = student ? 'STALE_STATE' : 'NOT_FOUND'
      const receipt = { op_id: operation.op_id, status: 'rejected', code, class_seq: null, committed_at: null,
        changes: [], warnings: [], ...(student && { current: { rev: student.rev, value: student.value } }) }
      await saveNeedsAttentionInTransaction(tx, scope, operation, { reason: code, code, level: 'receipt', receipt, movedAt: Date.now() })
      await removeOperationInTransaction(tx, scope, operation.op_id)
      await observeSettlement(tx, scope, operation.op_id, 'rejected', code, receipt, true)
      continue
    }
    const rev = student?.rev ?? 0
    const basis = student?.basis_rev ?? rev
    const changes = projectors[operation.type](operation, () => student?.value ?? null).map(row => ({
      ...row, prev_rev: rev, rev: rev + 1, prev_basis_rev: basis, basis_rev: rev + 1, last_op_id: operation.op_id,
    }))
    const receipt = { op_id: operation.op_id, status: 'committed', code: 'OK', replayed: false,
      class_seq: ++sequence, committed_at: new Date().toISOString(), changes, warnings: [],
      result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
    await applyReceiptInTransaction(tx, scope, receipt)
    await removeOperationInTransaction(tx, scope, operation.op_id)
    await observeSettlement(tx, scope, operation.op_id, 'committed', 'OK', receipt, false)
  }
  return true
}

async function settleDemoCorrections(tx, scope, operations) {
  const eligible = operations.filter(op => op.status === 'queued' &&
    [REDO_CORRECTION, SET_CORRECTION_DUE].includes(op.type))
  if (!eligible.length) return false
  const rows = await listConfirmedRowsByEntityInTransaction(tx, scope, 'correction')
  const { appliedSeq, seenSeq } = await getClassStateInTransaction(tx, scope)
  let sequence = Math.max(appliedSeq, seenSeq)
  for (const op of eligible) {
    const { correction_id, next_correction_id, next_due_on, due_on } = op.payload
    const row = rows.find(entry => entry.key.correction_id === correction_id && entry.rev === op.expect?.rev)
    if (!row) continue
    const change = (key, rev, basis, prev, value) => ({
      entity: 'correction', key: { correction_id: key },
      prev_rev: rev, rev: rev + 1, prev_basis_rev: basis, basis_rev: rev + 1,
      prev_value: prev, value, last_op_id: op.op_id,
    })
    const changes = []
    if (op.type === REDO_CORRECTION) {
      const { task_id, student_id, status } = row.value
      const rounds = rows.filter(entry => entry.value?.task_id === task_id && entry.value.student_id === student_id)
      changes.push(change(correction_id, row.rev, row.basis_rev, { status }, { status: 'redo' }))
      changes.push(change(next_correction_id, 0, 0, null, {
        task_id, student_id, round: Math.max(...rounds.map(entry => entry.value.round)) + 1,
        status: 'required', due_on: next_due_on, note: null, overdue_on: null,
      }))
    } else if (row.value.due_on !== due_on) {
      changes.push(change(correction_id, row.rev, row.basis_rev, { due_on: row.value.due_on }, { due_on }))
    }
    const receipt = { op_id: op.op_id, status: 'committed', code: 'OK', replayed: false,
      class_seq: ++sequence, committed_at: new Date().toISOString(), changes, warnings: [],
      result: { noop: !changes.length, transactions: [], effects_added: [], effects_reversed: [] } }
    await applyReceiptInTransaction(tx, scope, receipt)
    await removeOperationInTransaction(tx, scope, op.op_id)
    await observeSettlement(tx, scope, op.op_id, 'committed', 'OK', receipt, false)
  }
  return sequence > Math.max(appliedSeq, seenSeq)
}

async function seedDemoToday(db, withCorrections = false) {
  const date = reviewDeviceDay(Date.now())
  return runStorageTransaction(db, ['localLogin', 'classState', 'confirmedRows'], 'readwrite', async tx => {
    if ((await getLocalLoginInTransaction(tx))?.accountId !== DEMO_SCOPE.accountId) return false
    if ((await getClassStateInTransaction(tx, DEMO_SCOPE)).clearedLocally) return false
    const tasks = await listConfirmedRowsByEntityInTransaction(tx, DEMO_SCOPE, 'task')
    if (todayTasks(tasks, date).length) return false
    const rows = buildTaskRows({
      date,
      students: DEMO_ROWS.filter(row => row.entity === 'student' && row.value.enrollment_status === 'enrolled'),
      tasks: [{ title: '數學習作 p.12' }, { title: '國語習作 第 3 課' }],
      newId: () => globalThis.crypto.randomUUID(),
    })
    if (withCorrections) {
      const task = rows.find(row => row.entity === 'task')
      rows.push({
        entity: 'correction', key: { correction_id: globalThis.crypto.randomUUID() }, rev: 1, basis_rev: 1,
        value: { task_id: task.key.task_id, student_id: studentIdOf(7), round: 1, status: 'returned',
          due_on: date, note: null, overdue_on: null },
      })
    }
    const { clearGeneration } = await getClassStateInTransaction(tx, DEMO_SCOPE)
    await applyReadRowsInTransaction(tx, { ...DEMO_SCOPE, clearGeneration }, rows)
    return true
  })
}

export function observeDemoStudentMode() {
  if (!demoEnabled()) return undefined
  async function seedToday() {
    const db = await appStore.whenDatabaseReady()
    const { usable, record } = await readMode(db)
    if (!usable || record.status !== 'active' || !sameScope(record, DEMO_SCOPE)) return
    if (await seedDemoToday(db)) appStore.notifyDataChanged()
  }
  const refresh = () => { void seedToday().catch(reportDemoError) }
  refresh()
  return appStore.subscribeDataChanged(refresh)
}

export function create() {
  const api = Object.freeze({
    async enter(options) {
      await initialDemoEntry
      return enter(options)
    },
    createPending, createNeedsAttention, pauseOnePending, expireLogin,
  })
  const params = new URLSearchParams(globalThis.location?.search)
  const demo = params.get('demo')
  const scenario = params.get('scenario')
  if (demo === '1' && scenario !== 'v33-error') {
    const open = scenario === 'review' ? enterReview : scenario === 'v33-loading' ? () => enterLoadingDemo(enter) : enter
    initialDemoEntry = appStore.whenDatabaseReady().then(async db => {
      const { usable, record } = await readMode(db)
      if (usable && record.status === 'active') return
      const login = await getLocalLogin(db)
      const classId = demoClassId(login)
      if (classId && (await getClassState(db, { accountId: login.accountId, classId })).clearedLocally) return
      await open({ today: !scenario && !globalThis.__pptTestSkipDefaultDemoTasks,
        taskOverview: scenario === 'task-overview', villageHistory: scenario === 'village-history',
        legacyEffect: scenario === 'legacy-effect',
        comments: scenario === 'comments', projection: scenario === 'v33-projection' })
    }).catch(reportDemoError)
  }
  return api
}
