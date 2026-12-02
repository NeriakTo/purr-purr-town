import {
  HISTORY_STORE, getHistory, revealCheckinHistoryWithAttention, saveCheckinHistory, setCheckinHistoryVisibilityInTransaction,
} from '../checkin-result/result-storage.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { createOperationBatch, projectors } from '../ops/index.js'
import { listReadOperationsInTransaction } from '../read/read-queries.js'
import { withTaskAssignments } from '../read/task-assignments.js'
import {
  CLASS_WRITE_STORES, deleteDraftInTransaction, getClassStateInTransaction, getDraftInTransaction, getLocalLoginInTransaction,
  listOperationsInTransaction, readClassWritePolicyInTransaction, requestResult, resolveExpectInTransaction, runStorageTransaction, saveDraftInTransaction, StorageError,
} from '../storage/queue-storage.js'
import { checkinModel, DEFAULT_MARK, newDraft, planCheckin, reconcileDraft } from './checkin-model.js'

const DRAFT_STORE = 'checkInDrafts'
const READ_STORES = ['confirmedRows', 'queuedOps', 'classState', 'localLogin', 'readOperations']
const STORES = [...READ_STORES, DRAFT_STORE]
const idOf = taskId => JSON.stringify(['teacher-checkin', taskId])
const options = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }

async function readRows(tx, scope, exclude = new Set()) {
  const login = await getLocalLoginInTransaction(tx)
  if (login?.accountId !== scope.accountId) throw new StorageError('CHECKIN_SCOPE_CHANGED', '登入已變更')
  const [confirmed, queue, state] = await Promise.all([
    listConfirmedRowsInTransaction(tx, scope),
    listOperationsInTransaction(tx, scope),
    getClassStateInTransaction(tx, scope),
  ])
  const operations = queue.filter(operation => !exclude.has(operation.op_id))
  const projected = withLocalClassCreation(operations, state)
  const { rows } = projectRows(confirmed, projected, projectors)
  return { rows, confirmed, queue, state }
}

async function readAssignmentRows(tx, scope) {
  const [{ rows, confirmed, queue, state }, operations] = await Promise.all([
    readRows(tx, scope),
    listReadOperationsInTransaction(tx, scope),
  ])
  return { rows: withTaskAssignments(rows, confirmed, queue, operations, state), state }
}

async function resolveStudentVersions(tx, scope, model, operations = []) {
  const versions = new Map(operations.map(operation => [operation.payload.student_id, operation.expect]))
  await Promise.all(model.people.filter(person => person.status === 'pending' && !versions.has(person.id)).map(async person => {
    versions.set(person.id, await resolveExpectInTransaction(tx, scope, {
      entity: 'submission', key: { task_id: model.taskId, student_id: person.id },
    }))
  }))
  return versions
}

export function readCheckin(db, scope, activeTask) {
  const stores = activeTask ? [...STORES, 'queuedTargets'] : STORES
  return runStorageTransaction(db, stores, 'readonly', async tx => {
    const [context, records] = await Promise.all([
      readAssignmentRows(tx, scope),
      requestResult(tx.objectStore(DRAFT_STORE).index('byClass').getAll([scope.accountId, scope.classId])),
    ])
    const drafts = new Map()
    for (const { draftId, draft } of records) {
      if (draft?.taskId && draft.generation && draftId === idOf(draft.taskId)) drafts.set(draft.taskId, draft)
    }
    if (!activeTask) return { ...context, drafts }
    const model = checkinModel(context.rows, activeTask.taskId, activeTask.date)
    const localVersions = await resolveStudentVersions(tx, scope, model)
    return { ...context, drafts, model, localVersions }
  })
}

async function storeDraft(tx, scope, taskId, draft) {
  const value = { ...draft, taskId, generation: options.randomUUID() }
  await saveDraftInTransaction(tx, scope, idOf(taskId), value)
  return value
}

export function openDraft(db, scope, taskId, date, { firstOnly = false } = {}) {
  return runStorageTransaction(db, [...STORES, HISTORY_STORE], 'readwrite', async tx => {
    const { rows, state } = await readAssignmentRows(tx, scope)
    const model = checkinModel(rows, taskId, date)
    const current = await getDraftInTransaction(tx, scope, idOf(taskId))
    const writeCode = (await readClassWritePolicyInTransaction(tx, scope, state)).code
    if (writeCode || model.availability !== 'open') return { draft: current ?? newDraft(model), model, writeCode }
    if (firstOnly && !current && (!model.people.some(person => person.status === 'pending') ||
        (await getHistory(tx, scope)).some(round => round.taskId === taskId))) return null
    const draft = current ? reconcileDraft(current, model) : newDraft(model)
    const saved = draft === current && current.date === date ? current : await storeDraft(tx, scope, taskId, { ...draft, date })
    await setCheckinHistoryVisibilityInTransaction(tx, scope, true)
    return { draft: saved, model }
  })
}

async function checkGeneration(tx, scope, taskId, generation) {
  const current = await getDraftInTransaction(tx, scope, idOf(taskId))
  if (!generation || current?.generation !== generation) {
    throw new StorageError('CHECKIN_DRAFT_CHANGED', '草稿已更新')
  }
  return current
}

export function updateDraft(db, scope, taskId, generation, draft) {
  return runStorageTransaction(db, ['localLogin', ...CLASS_WRITE_STORES, DRAFT_STORE], 'readwrite', async tx => {
    await checkGeneration(tx, scope, taskId, generation)
    return storeDraft(tx, scope, taskId, draft)
  })
}

export function discardDraft(db, scope, taskId, generation) {
  return runStorageTransaction(db, ['localLogin', 'classState', DRAFT_STORE], 'readwrite', async tx => {
    await checkGeneration(tx, scope, taskId, generation)
    await deleteDraftInTransaction(tx, scope, idOf(taskId), { explicitDiscard: true })
  })
}

export function discardEmptyDraftWithHistory(db, scope, taskId, generation) {
  return runStorageTransaction(db, ['localLogin', ...CLASS_WRITE_STORES, DRAFT_STORE, HISTORY_STORE], 'readwrite', async tx => {
    const draft = await getDraftInTransaction(tx, scope, idOf(taskId))
    if (!draft || draft.generation !== generation || draft.marks.size || draft.excludedGroups.size ||
        draft.changes.size || draft.choice !== DEFAULT_MARK) return false
    const history = await getHistory(tx, scope)
    if ((await readClassWritePolicyInTransaction(tx, scope)).code || !history.some(round => round.taskId === taskId)) return false
    await deleteDraftInTransaction(tx, scope, idOf(taskId))
    return true
  })
}

export async function submitCheckin(db, scope, model, generation, expected, runtime = getSyncRuntime()) {
  if (!expected.items.length) return { kind: 'empty' }
  const { taskId, date } = model
  const result = await createOperationBatch(db, scope, expected.items, {
    ...(runtime?.operationOptions ?? options),
    extraStores: [DRAFT_STORE, HISTORY_STORE, 'deviceSettings'],
    async afterCreateInTransaction(tx, batchScope, operations) {
      const draft = await checkGeneration(tx, batchScope, taskId, generation)
      // 核對送出前已存在的投影，排除這個交易剛建的操作。
      const { rows } = await readRows(tx, batchScope, new Set(operations.map(operation => operation.op_id)))
      const current = checkinModel(rows, taskId, date)
      // 這個交易剛新增索引，送出對象要用每筆操作入列前取得的版次。
      const localVersions = await resolveStudentVersions(tx, batchScope, current, operations)
      const plan = planCheckin(current, draft, localVersions)
      if (current.version !== model.version || draft.date !== date ||
          JSON.stringify(plan.items) !== JSON.stringify(expected.items) ||
          operations.some((operation, index) => JSON.stringify(operation.expect) !== JSON.stringify(plan.items[index]?.expect))) {
        throw new StorageError('CHECKIN_DATA_CHANGED', '點收資料已更新')
      }
      await deleteDraftInTransaction(tx, batchScope, idOf(taskId))
      await saveCheckinHistory(tx, batchScope, { ...current, estimatedLateDeduction: current.latePenalty?.amount },
        operations, { skipped: plan.skipped, hidden: !plan.skipped.length, withSnapshot: true })
    },
  })
  if (result.kind !== 'created') return result
  // 完成前查一次其他分頁可能已寫入的拒絕。之後抵達的收據走既有同步提示。
  // 即使此次查詢失敗，點收操作與輪次也已成功寫入。
  await revealCheckinHistoryWithAttention(db, scope, result.operations[0].op_id).catch(() => {})
  return {
    kind: 'created',
    handoff: {
      scope: { accountId: scope.accountId, classId: scope.classId }, taskId, batchId: result.batchId,
      operationIds: result.operations.map(operation => operation.op_id),
      studentIds: result.operations.map(operation => operation.payload.student_id),
    },
  }
}
