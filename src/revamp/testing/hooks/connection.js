import { appStore } from '../../app/app-store.js'
import { applyReadRowsInTransaction } from '../../data/confirmed-data.js'
import {
  createOperations, listNeedsAttention, listOperations, removeOperation, runStorageTransaction, saveNeedsAttention, updateOperation,
} from '../../storage/queue-storage.js'

export const name = 'connection'

function context() {
  const { db, scope } = appStore.getState()
  if (!db || !scope) throw new Error('先進入測試班')
  return { db, scope }
}

function original(scope, client_seq, type, payload, expect) {
  const createdAt = Date.now()
  return { ...scope, op_id: crypto.randomUUID(), v: 1, client_seq, type, payload, expect, createdAt,
    client_time: new Date(createdAt).toISOString(), status: 'queued' }
}

async function records(inputs, notify = true) {
  const { db, scope } = context()
  const ids = []
  for (const [index, input] of inputs.entries()) {
    const { type, payload, expect, receipt, ...details } = input
    const operation = original(scope, index + 1, type, payload, expect)
    ids.push(operation.op_id)
    await saveNeedsAttention(db, scope, operation, {
      movedAt: Date.now(), level: 'receipt', ...details,
      ...(receipt && { receipt: { ...receipt, op_id: operation.op_id } }),
    })
  }
  if (notify) appStore.notifyDataChanged()
  return ids
}

async function pending(inputs) {
  const { db, scope } = context()
  const entries = await createOperations(db, scope, inputs, { now: Date.now })
  appStore.notifyDataChanged()
  return entries.map(item => item.op_id)
}

async function patch(opId, changes) {
  const { db, scope } = context()
  await updateOperation(db, scope, opId, changes)
  appStore.notifyDataChanged()
}

async function inspect() {
  const { db, scope } = context()
  return { queue: await listOperations(db, scope), attention: await listNeedsAttention(db, scope) }
}

async function discardPending(opId) {
  const { db, scope } = context()
  const removed = await removeOperation(db, scope, opId)
  if (!removed) throw new Error('找不到指定的測試待送')
  appStore.notifyDataChanged()
}


async function replaceRecord(id, changes) {
  const { db, scope } = context()
  const record = (await listNeedsAttention(db, scope)).find(item => item.op_id === id)
  await saveNeedsAttention(db, scope, record.operation, { ...record, ...changes })
}

const replaceCurrent = (id, current) => replaceRecord(id, { current })

async function confirmed(rows) {
  const { db, scope } = context()
  await runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx => applyReadRowsInTransaction(tx, scope, rows))
  appStore.notifyDataChanged()
}

async function transactions(rows) {
  const { db, scope } = context()
  await runStorageTransaction(db, ['readTransactions'], 'readwrite', tx => {
    for (const row of rows) tx.objectStore('readTransactions').put({ ...scope, ...row })
  })
  appStore.notifyDataChanged()
}

async function undoConflict({ type, current, legacy, payload = {}, targetId }) {
  const { db, scope } = context()
  const student_id = 'student-01'
  const target = original(scope, 1, type, { student_id, task_id: '測試作業01', status: 'late', ...payload })
  if (targetId) target.op_id = targetId
  const tx = db.transaction('readOperations', 'readwrite')
  const store = tx.objectStore('readOperations')
  store.put({ ...target, class_seq: 1 })
  if (legacy) {
    const resolution = original(scope, 2, 'legacy_effect.resolve', target.payload)
    store.put({ ...resolution, class_seq: 2 })
    current.last_op_id = resolution.op_id
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })
  return records([{ type: 'op.undo', payload: { target_op_id: target.op_id, targets: [] },
    reason: 'UNDO_CONFLICT', code: 'UNDO_CONFLICT', current,
    receipt: { status: 'rejected', code: 'UNDO_CONFLICT', current } }])
}

export const create = () => ({ records, pending, patch, inspect, discardPending, replaceCurrent, replaceRecord, confirmed,
  transactions, undoConflict })
