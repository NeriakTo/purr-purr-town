import {
  createOperationsInTransaction, deleteNeedsAttentionInTransaction, getLocalLoginInTransaction,
  listNeedsAttentionInTransaction, requestResult, resolveExpectInTransaction, runStorageTransaction,
  serializeEntityKey, StorageError, writeClassDataInTransaction,
} from '../storage/queue-storage.js'
import { changedTaskFields } from '../today/edit-task.js'
import {
  canReapply, compareAttentionOrder, describeAttention, groupAttention,
} from './groups.js'
import { requiresCancellation } from '../sender/cancellation.js'

const ATTENTION_STORES = ['localLogin', 'needsAttention']
const REAPPLY_STORES = [...ATTENTION_STORES, 'classState', 'queueCounters', 'queuedOps', 'queuedTargets', 'confirmedRows']
const isTaskEdit = record => record.operation.type === 'task.update'

async function readAuthorized(tx, scope) {
  const login = await getLocalLoginInTransaction(tx)
  if (!login) return { kind: 'login_required' }
  if (login.accountId !== scope.accountId) return { kind: 'account_mismatch' }
  return { records: await listNeedsAttentionInTransaction(tx, scope) }
}

function selectRecords(records, opIds) {
  const ids = new Set(opIds)
  const selected = records.filter(record => ids.has(record.op_id)).sort(compareAttentionOrder)
  if (selected.length !== ids.size || selected.length === 0) return { kind: 'not_found' }
  const blocked = selected.find(record => requiresCancellation(record.reason))
  if (blocked) return { kind: 'requires_cancellation', reason: blocked.reason }
  return { selected }
}

async function deleteRecords(tx, scope, records) {
  for (const record of records) await deleteNeedsAttentionInTransaction(tx, scope, record.op_id)
}

export async function readAttentionGroups({ db, describeTargets }, scope) {
  const snapshot = await runStorageTransaction(db, ATTENTION_STORES, 'readonly', tx => readAuthorized(tx, scope))
  if (!snapshot.records) return []
  return groupAttention(await describeAttention(snapshot.records, describeTargets))
}

async function acknowledge({ db, isActive = () => true, extraStores = [], verify }, scope, select) {
  try {
    return await runStorageTransaction(db, [...new Set([...ATTENTION_STORES, 'classState', ...extraStores])], 'readwrite', async tx => {
      const snapshot = await readAuthorized(tx, scope)
      if (!snapshot.records) return snapshot
      const choice = select(snapshot.records)
      if (!choice.selected) return choice
      if (verify && !await verify(tx, scope, choice.selected)) return { kind: 'attention_changed' }
      if (!isActive()) return { kind: 'attention_changed' }
      if (choice.selected.some(isTaskEdit)) {
        await writeClassDataInTransaction(tx, scope, () => deleteRecords(tx, scope, choice.selected))
      } else await deleteRecords(tx, scope, choice.selected)
      if (!isActive()) throw new StorageError('ATTENTION_CHANGED', '待處理班級已變更')
      return { kind: 'acknowledged', count: choice.selected.length }
    })
  } catch {
    return { kind: 'storage_error' }
  }
}

export function acknowledgeAttention(context, scope, opIds, displayed) {
  const expected = displayed && new Map(displayed.map(record => [record.op_id, JSON.stringify(record)]))
  return acknowledge(context, scope, records => {
    const choice = selectRecords(records, opIds)
    if (expected && choice.selected?.some(record => JSON.stringify(record) !== expected.get(record.op_id))) {
      return { kind: 'attention_changed' }
    }
    return choice
  })
}

export function acknowledgeAttentionReason(context, scope, reason) {
  return acknowledge(context, scope, records => requiresCancellation(reason)
    ? { kind: 'requires_cancellation', reason }
    : { selected: records.filter(record => record.reason === reason) })
}

export async function reapplyAttention({ db, describeTargets, clock, isActive = () => true }, scope, opIds, displayed) {
  try {
    const snapshot = await runStorageTransaction(db, ATTENTION_STORES, 'readonly', tx => readAuthorized(tx, scope))
    if (!snapshot.records) return snapshot
    const initial = selectRecords(snapshot.records, opIds)
    if (!initial.selected) return initial
    const latest = initial.selected.at(-1)
    if (!canReapply(latest)) return { kind: 'unsupported' }
    if (displayed) {
      const groups = groupAttention(await describeAttention(snapshot.records, describeTargets))
      const group = groups.find(group => group.latest.op_id === latest.op_id)
      if (JSON.stringify(group?.members) !== JSON.stringify(displayed)) return { kind: 'attention_changed' }
    }

    const { expectTarget, targets } = await describeTargets(latest.operation)
    if (!expectTarget) return { kind: 'unsupported' }

    return await runStorageTransaction(db, REAPPLY_STORES, 'readwrite', async tx => {
      const fresh = await readAuthorized(tx, scope)
      if (!fresh.records) return fresh
      if (!isActive() || (displayed && JSON.stringify(fresh.records) !== JSON.stringify(snapshot.records))) {
        return { kind: 'attention_changed' }
      }
      const choice = selectRecords(fresh.records, opIds)
      if (!choice.selected) return choice
      const record = choice.selected.at(-1)
      if (!canReapply(record)) return { kind: 'unsupported' }
      if (record.current.rev !== latest.current.rev) return { kind: 'attention_changed' }

      const resolved = await resolveExpectInTransaction(tx, scope, expectTarget)
      if (displayed && resolved.rev > record.current.rev) return { kind: 'attention_changed' }
      let expect = resolved.after_op ? resolved : { rev: record.current.rev }
      const { type } = record.operation
      let { payload } = record.operation
      if (isTaskEdit(record)) {
        const key = [scope.accountId, scope.classId, expectTarget.entity, serializeEntityKey(expectTarget.key)]
        const task = await requestResult(tx.objectStore('confirmedRows').get(key))
        if (resolved.after_op || resolved.rev > record.current.rev || record.current.value?.voided ||
            (task && (task.value === null || task.value?.voided))) return { kind: 'attention_changed' }
        const changes = changedTaskFields(payload, record.current.value)
        if (!Object.keys(changes).length) {
          await writeClassDataInTransaction(tx, scope, () => deleteRecords(tx, scope, choice.selected))
          if (!isActive()) throw new StorageError('ATTENTION_CHANGED', '待處理班級已變更')
          return { kind: 'acknowledged', count: choice.selected.length }
        }
        expect = { rev: record.current.rev }
        payload = { task_id: payload.task_id, ...changes }
      }
      await deleteRecords(tx, scope, choice.selected)
      const [operation] = await createOperationsInTransaction(tx, scope, [{ type, payload, expect, targets }], { now: clock.now })
      if (displayed) await requestResult(tx.objectStore('queuedOps').put({ ...operation, reappliedAttention: true }))
      if (!isActive()) throw new StorageError('ATTENTION_CHANGED', '待處理班級已變更')
      return { kind: 'reapplied', operation }
    })
  } catch (error) {
    return { kind: error?.code === 'CLASS_NOT_CREATED' ? 'class_not_created' : 'storage_error' }
  }
}
