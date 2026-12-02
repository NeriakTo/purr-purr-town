import { appStore } from '../../app/app-store.js'
import { enterClass } from '../../app/entry-page.js'
import { enableDemoPin } from '../../pin/pin-gate.js'
import { applyReadRowsInTransaction, listConfirmedRowsByEntityInTransaction } from '../../data/confirmed-data.js'
import { observeSettlement, SETTLE_STORES } from '../../sender/sender-storage.js'
import {
  createOperations, getLocalLogin, getLocalLoginInTransaction, listOperations, listOperationsInTransaction,
  removeOperationInTransaction, runStorageTransaction,
  saveLocalLogin, saveNeedsAttention, updateOperation,
} from '../../storage/queue-storage.js'
import { pairKey, PROPOSAL_TYPE, sameScope, todayTasks } from '../../student-mode/student-mode-model.js'
import { isStudentModeActiveInTransaction, readMode } from '../../student-mode/student-mode-session.js'
import { demoClassId, DEMO_REVIEW_SCOPE, DEMO_ROWS, DEMO_SCOPE, seedDemoClass } from '../demo/demo-class.js'
import { seedDemoComments } from '../demo/demo-comments.js'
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

async function enter({ taskOverview = false, villageHistory = false, comments = false, projection = false } = {}) {
  const db = await appStore.whenDatabaseReady()
  const previousLogin = await getLocalLogin(db)
  const demo = demoEnabled()
  await seedDemoClass(db, { now: Date.now(), withSettings: demo, withSeating: demo, withSchoolCommentClass: demo })
  if (demo && taskOverview) await seedDemoTaskOverview(db, Date.now())
  if (demo && villageHistory) await seedDemoVillageHistory(db, Date.now())
  if (demo && comments) await seedDemoComments(db, Date.now())
  if (demo && projection) await seedDemoProjection(db, Date.now())
  appStore.notifyDataChanged()
  if (demoEnabled()) {
    enableDemoPin(DEMO_SCOPE.accountId)
    const current = appStore.getCurrentClass()
    if (previousLogin?.accountId !== DEMO_SCOPE.accountId ||
        current?.classId !== DEMO_SCOPE.classId || current.accountId !== DEMO_SCOPE.accountId) {
      await enterClass({ ...DEMO_SCOPE, classroomName: '測試班' })
    }
    if (projection) appStore.navigateTo('work')
  } else {
    appStore.setCurrentClass(DEMO_SCOPE)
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
  appStore.notifyDataChanged()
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

  async function settle() {
    const changed = await runStorageTransaction(db, SETTLE_STORES, 'readwrite', async tx => {
      const login = await getLocalLoginInTransaction(tx)
      if (login?.accountId !== scope.accountId || demoClassId(login) !== scope.classId) return false
      const operations = await listOperationsInTransaction(tx, scope)
      const cancellations = operations.filter(op => op.status === 'cancelling' && op.cancelSource === 'teacher')
      // 假權杖不會啟動送出器。示範班只結案老師已標記放棄的原筆。
      for (const { op_id } of cancellations) {
        await removeOperationInTransaction(tx, scope, op_id)
        await observeSettlement(tx, scope, op_id, 'cancelled', 'OK', undefined, false)
      }
      return cancellations.length > 0
    })
    if (changed) appStore.notifyDataChanged()
  }

  const refresh = () => { void settle().catch(reportDemoError) }
  refresh()
  return appStore.subscribeDataChanged(refresh)
}

export function observeDemoStudentMode() {
  if (!demoEnabled()) return undefined
  async function seedToday() {
    const db = await appStore.whenDatabaseReady()
    const { usable, record } = await readMode(db)
    if (!usable || record.status !== 'active' || !sameScope(record, DEMO_SCOPE)) return
    const date = reviewDeviceDay(Date.now())
    const saved = await runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', async tx => {
      if ((await getLocalLoginInTransaction(tx))?.accountId !== DEMO_SCOPE.accountId) return false
      const tasks = await listConfirmedRowsByEntityInTransaction(tx, DEMO_SCOPE, 'task')
      if (todayTasks(tasks, date).length) return false
      const rows = buildTaskRows({
        date,
        students: DEMO_ROWS.filter(row => row.entity === 'student' && row.value.enrollment_status === 'enrolled'),
        tasks: [{ title: '數學習作 p.12' }, { title: '國語習作 第 3 課' }],
        newId: () => globalThis.crypto.randomUUID(),
      })
      await applyReadRowsInTransaction(tx, DEMO_SCOPE, rows)
      return true
    })
    if (saved) appStore.notifyDataChanged()
  }
  const refresh = () => { void seedToday().catch(reportDemoError) }
  refresh()
  return appStore.subscribeDataChanged(refresh)
}

export function observeDemoStudentProposals(db, scope) {
  if (!db || !scope || !demoEnabled()) return undefined

  async function settle() {
    const { usable, record } = await readMode(db)
    // 學生點收期間維持待送的示範。老師用 PIN 退出後才在本機形成待確認列。
    if (!usable || record.status !== 'exited' || !sameScope(record, scope)) return
    const changed = await runStorageTransaction(db, [...SETTLE_STORES, 'confirmedRows', 'deviceSettings'], 'readwrite', async tx => {
      const login = await getLocalLoginInTransaction(tx)
      if (login?.accountId !== scope.accountId || demoClassId(login) !== scope.classId ||
          await isStudentModeActiveInTransaction(tx)) return false
      const operations = (await listOperationsInTransaction(tx, scope))
        .filter(op => op.type === PROPOSAL_TYPE && op.status === 'queued')
      if (!operations.length) return false
      const existing = await listConfirmedRowsByEntityInTransaction(tx, scope, 'confirmation')
      const pending = new Map(existing.filter(row => row.value?.kind === 'leader_proposal' && row.value.status === 'pending')
        .map(row => [pairKey(row.value), row]))
      for (const { payload, op_id, client_time } of operations) {
        const { task_id, student_id, proposed_status } = payload
        const target = pairKey(payload)
        const previous = pending.get(target)
        const rows = []
        if (previous) rows.push({ ...previous, rev: previous.rev + 1, value: {
          ...previous.value, status: 'superseded', processed_op_id: op_id, processed_at: client_time,
        } })
        pending.delete(target)
        if (proposed_status !== 'pending') {
          const created = { entity: 'confirmation', key: { confirmation_id: op_id }, rev: 1, value: {
            kind: 'leader_proposal', status: 'pending', task_id, student_id, proposed_status,
            created_op_id: op_id, created_at: client_time, processed_op_id: null, processed_at: null, batch_id: null, held_reason: null,
          } }
          rows.push(created)
          pending.set(target, created)
        }
        await applyReadRowsInTransaction(tx, scope, rows)
        await removeOperationInTransaction(tx, scope, op_id)
      }
      return true
    })
    if (changed) appStore.notifyDataChanged()
  }

  const refresh = () => { void settle().catch(reportDemoError) }
  refresh()
  return appStore.subscribeDataChanged(refresh)
}

export function create() {
  const api = Object.freeze({ enter, createPending, createNeedsAttention, pauseOnePending, expireLogin })
  const params = new URLSearchParams(globalThis.location?.search)
  const demo = params.get('demo')
  const scenario = params.get('scenario')
  if (demo === '1' && scenario !== 'v33-error') {
    const open = scenario === 'review' ? enterReview : scenario === 'v33-loading' ? () => enterLoadingDemo(enter) : enter
    initialDemoEntry = appStore.whenDatabaseReady().then(async db => {
      const { usable, record } = await readMode(db)
      if (usable && record.status === 'active') return
      await open({ taskOverview: scenario === 'task-overview', villageHistory: scenario === 'village-history',
        comments: scenario === 'comments', projection: scenario === 'v33-projection' })
    }).catch(reportDemoError)
  }
  return api
}
