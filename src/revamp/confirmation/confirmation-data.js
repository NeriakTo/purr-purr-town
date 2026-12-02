import { useEffect, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { acknowledgeAttention } from '../attention/attention.js'
import { compareAttentionOrder } from '../attention/groups.js'
import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { splitSubmitBatches } from '../net/batches.js'
import { createOperationBatch } from '../ops/index.js'
import {
  getDeviceSettingInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, requestResult, runStorageTransaction, StorageError,
} from '../storage/queue-storage.js'
import { isStudentModeActiveInTransaction } from '../student-mode/student-mode-session.js'
import { buildConfirmationModel, CONFIRM, MARK, REJECT, resolutionOf, sameDecisionEntry } from './confirmation-model.js'

const entities = ['confirmation', 'student', 'group', 'task', 'submission']
export const confirmationStores = ['confirmedRows', 'queuedOps', 'localLogin']

export async function readConfirmationInTransaction(tx, scope, excluded = new Set()) {
  const [login, rows, queue] = await Promise.all([
    getLocalLoginInTransaction(tx),
    Promise.all(entities.map(entity => listConfirmedRowsByEntityInTransaction(tx, scope, entity))),
    listOperationsInTransaction(tx, scope),
  ])
  if (login?.accountId !== scope.accountId) return null
  return buildConfirmationModel({ rows: rows.flat(), queue: queue.filter(operation => !excluded.has(operation.op_id)) })
}

async function readResolution(tx, scope, model, source) {
  const direct = resolutionOf(model, source)
  if (direct || !source) return direct
  const confirmation = model.confirmations.get(source.id)?.value
  if (confirmation?.status !== 'superseded' || !confirmation.processed_op_id) return null
  const operation = await requestResult(tx.objectStore('readOperations')
    .get([scope.accountId, scope.classId, confirmation.processed_op_id]))
  return resolutionOf(model, source, operation)
}

export function readConfirmation(db, scope, history = false, source) {
  const stores = history ? [...confirmationStores, 'needsAttention', 'readOperations'] : confirmationStores
  return runStorageTransaction(db, stores, 'readonly', async tx => {
    const model = await readConfirmationInTransaction(tx, scope)
    if (!model || !history) return model
    const [attention, queue, resolution] = await Promise.all([
      listNeedsAttentionInTransaction(tx, scope), listOperationsInTransaction(tx, scope),
      readResolution(tx, scope, model, source),
    ])
    return { ...model, resolution, attention: attention.sort(compareAttentionOrder),
      queuedIds: new Set(queue.map(operation => operation.op_id)) }
  })
}

export function useConfirmation(scope, history = false, source) {
  const { db, scope: currentScope, dataVersion } = useAppState()
  const [snapshot, setSnapshot] = useState(null)
  useEffect(() => {
    if (!db || !scope || scope !== currentScope) return undefined
    let live = true
    readConfirmation(db, scope, history, source).then(
      model => { if (live) setSnapshot({ db, scope, model, error: !model }) },
      () => { if (live) setSnapshot({ db, scope, error: true }) },
    )
    return () => { live = false }
  }, [db, currentScope, dataVersion, history, scope, source])
  return snapshot && currentScope === scope && snapshot.db === db && snapshot.scope === scope ? snapshot : null
}

export async function saveConfirmation(db, scope, action, isActive) {
  const runtime = getSyncRuntime()
  const { kind, entries, mark } = action
  const items = entries.map(entry => kind === 'mark'
    ? { type: MARK, input: { task_id: entry.task_id, student_id: entry.student_id, status: mark } }
    : { type: kind === 'reject' ? REJECT : CONFIRM, input: { confirmation_id: entry.id } })
  const result = await createOperationBatch(db, scope, items, {
    now: Date.now, randomUUID: () => globalThis.crypto.randomUUID(), ...runtime?.operationOptions,
    extraStores: ['deviceSettings'],
    async afterCreateInTransaction(tx, own, operations) {
      const stale = () => { throw new StorageError('CONFIRMATION_CHANGED', '待確認提議已變更') }
      if (!isActive() || await isStudentModeActiveInTransaction(tx)) stale()
      const model = await readConfirmationInTransaction(tx, own, new Set(operations.map(op => op.op_id)))
      if (!model) stale()
      const current = new Map(model.entries.map(entry => [entry.id, entry]))
      if (entries.some(entry => !sameDecisionEntry(entry, current.get(entry.id)))) stale()
      if (Object.hasOwn(action, 'teamId') &&
          model.entries.filter(entry => !entry.pending && entry.teamId === action.teamId).length !== entries.length) stale()
      if (kind === 'mark' && (mark === entries[0].mark || operations[0].expect?.rev !== entries[0].submissionRev)) stale()
      const relayPass = await getDeviceSettingInTransaction(tx, 'relay_pass')
      const { blocked, bodies } = splitSubmitBatches({ classId: own.classId, operations, relayPass })
      if (blocked || bodies.length !== 1) throw new StorageError('CONFIRMATION_REQUEST_LIMIT', '整組超過一次請求上限')
      if (!isActive()) stale()
    },
  })
  if (result.kind === 'created' && runtime) runtime.wake()
  if (result.code === 'CONFIRMATION_CHANGED') return { kind: 'stale' }
  if (result.code === 'CONFIRMATION_REQUEST_LIMIT' || ['request_too_large', 'payload_too_large'].includes(result.kind)) {
    return { kind: 'limit' }
  }
  return result
}

export function refreshConfirmation(scope, remote = false) {
  appStore.notifyDataChanged()
  if (remote) getSyncRuntime()?.requestRead(scope)
}

export function acknowledgeConfirmation(db, scope, source, displayed, resolution, isActive) {
  return acknowledgeAttention({
    db, isActive, extraStores: ['confirmedRows', 'queuedOps', 'deviceSettings', 'readOperations'],
    async verify(tx, own) {
      if (await isStudentModeActiveInTransaction(tx)) return false
      const current = await readConfirmationInTransaction(tx, own)
      const fresh = current && await readResolution(tx, own, current, source)
      return fresh?.opId === resolution.opId && fresh.status === resolution.status
    },
  }, scope, displayed.map(member => member.op_id), displayed)
}
