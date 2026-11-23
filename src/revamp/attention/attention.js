import {
  createOperationsInTransaction, deleteNeedsAttentionInTransaction, getLocalLoginInTransaction,
  listNeedsAttentionInTransaction, resolveExpectInTransaction, runStorageTransaction,
} from '../storage/queue-storage.js'
import {
  canReapply, compareAttentionOrder, describeAttention, groupAttention,
} from './groups.js'
import { requiresCancellation } from '../sender/cancellation.js'

const ATTENTION_STORES = ['localLogin', 'needsAttention']
const REAPPLY_STORES = [...ATTENTION_STORES, 'classState', 'queueCounters', 'queuedOps', 'queuedTargets', 'confirmedRows']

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

async function acknowledge({ db }, scope, select) {
  try {
    return await runStorageTransaction(db, ATTENTION_STORES, 'readwrite', async tx => {
      const snapshot = await readAuthorized(tx, scope)
      if (!snapshot.records) return snapshot
      const choice = select(snapshot.records)
      if (!choice.selected) return choice
      await deleteRecords(tx, scope, choice.selected)
      return { kind: 'acknowledged', count: choice.selected.length }
    })
  } catch {
    return { kind: 'storage_error' }
  }
}

export function acknowledgeAttention(context, scope, opIds) {
  return acknowledge(context, scope, records => selectRecords(records, opIds))
}

export function acknowledgeAttentionReason(context, scope, reason) {
  return acknowledge(context, scope, records => requiresCancellation(reason)
    ? { kind: 'requires_cancellation', reason }
    : { selected: records.filter(record => record.reason === reason) })
}

export async function reapplyAttention({ db, describeTargets, clock }, scope, opIds) {
  try {
    const snapshot = await runStorageTransaction(db, ATTENTION_STORES, 'readonly', tx => readAuthorized(tx, scope))
    if (!snapshot.records) return snapshot
    const initial = selectRecords(snapshot.records, opIds)
    if (!initial.selected) return initial
    const latest = initial.selected.at(-1)
    if (!canReapply(latest)) return { kind: 'unsupported' }

    const { expectTarget, targets } = await describeTargets(latest.operation)
    if (!expectTarget) return { kind: 'unsupported' }

    return await runStorageTransaction(db, REAPPLY_STORES, 'readwrite', async tx => {
      const fresh = await readAuthorized(tx, scope)
      if (!fresh.records) return fresh
      const choice = selectRecords(fresh.records, opIds)
      if (!choice.selected) return choice
      const record = choice.selected.at(-1)
      if (!canReapply(record)) return { kind: 'unsupported' }
      if (record.current.rev !== latest.current.rev) return { kind: 'attention_changed' }

      const resolved = await resolveExpectInTransaction(tx, scope, expectTarget)
      const expect = resolved.after_op ? resolved : { rev: record.current.rev }
      const { type, payload } = record.operation
      await deleteRecords(tx, scope, choice.selected)
      const [operation] = await createOperationsInTransaction(tx, scope, [{ type, payload, expect, targets }], { now: clock.now })
      return { kind: 'reapplied', operation }
    })
  } catch (error) {
    return { kind: error?.code === 'CLASS_NOT_CREATED' ? 'class_not_created' : 'storage_error' }
  }
}
