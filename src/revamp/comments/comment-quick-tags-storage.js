import { createOperation } from '../ops/index.js'
import { readAccountOperations } from '../sender/sender-storage.js'
import { sameWorkspace } from '../session/login-identity.js'
import { getLocalSessionState } from '../session/session.js'
import {
  CLASS_WRITE_STORES, getAccountSettingInTransaction, getClassStateInTransaction, getLocalLoginInTransaction,
  isCurrentClassInTransaction, listNeedsAttentionInTransaction, readClassWritePolicyInTransaction,
  runStorageTransaction, StorageError,
} from '../storage/queue-storage.js'
import { commentTagSubjects, quickTagsSave } from './comment-quick-tags.js'
import { quickTagsSetting } from './comment-quick-tags-cache.js'

const extraStores = ['accountSettings', 'needsAttention']
const authorized = (login, scope) => login?.accountId === scope.accountId &&
  (!scope.login || sameWorkspace(login, scope.login)) && getLocalSessionState(login, Date.now()) === 'valid'

export async function readQuickTagsInTransaction(tx, scope) {
  const [login, state, snapshot, queued, attention] = await Promise.all([
    getLocalLoginInTransaction(tx), getClassStateInTransaction(tx, scope),
    getAccountSettingInTransaction(tx, scope.accountId, quickTagsSetting),
    readAccountOperations(tx, scope.accountId), listNeedsAttentionInTransaction(tx, scope),
  ])
  if (!authorized(login, scope) || !await isCurrentClassInTransaction(tx, scope)) return { known: false, subjects: {} }
  const policy = await readClassWritePolicyInTransaction(tx, scope, state)
  const writable = !policy.code && !state.accessDenied && state.listedOnServer !== false &&
    (!state.classCreation || state.classCreation.listed === true) &&
    Boolean(policy.hasClassRow || state.listedOnServer === true)
  const known = snapshot !== undefined
  const subjects = Object.fromEntries(commentTagSubjects.map(([subject]) => [subject, {
    tags: null, pending: false, blocked: !known || !writable, ...(known && { expect: { rev: 0 } }),
  }]))
  for (const row of snapshot ?? []) {
    subjects[row.subject] = { ...subjects[row.subject], tags: row.tags, last_op_id: row.last_op_id, expect: { rev: row.rev } }
  }
  const pending = queued.filter(op => op.type === quickTagsSave)
    .sort((a, b) => a.classId.localeCompare(b.classId) || a.client_seq - b.client_seq)
  for (const op of pending) {
    const current = subjects[op.payload.subject]
    if (!current || !known) continue
    const dependsOnProjected = current.expect.after_op && current.source === op.classId &&
      op.expect.after_op === current.expect.after_op
    const dependsOnConfirmed = !current.expect.after_op && (op.expect.rev === current.expect.rev ||
      (current.last_op_id && op.expect.after_op === current.last_op_id))
    if (op.status === 'cancelling' || (!dependsOnProjected && !dependsOnConfirmed)) {
      current.blocked = true
      continue
    }
    current.tags = op.payload.tags
    current.pending = true
    current.source = op.classId
    current.blocked ||= op.classId !== scope.classId
    current.expect = { after_op: op.op_id }
  }
  for (const { operation, current, reason, code, op_id } of attention) {
    if (operation.type !== quickTagsSave) continue
    const row = subjects[operation.payload.subject]
    if (!row) continue
    const confirmedRev = snapshot?.find(item => item.subject === operation.payload.subject)?.rev ?? 0
    if ((code ?? reason) === 'STALE_STATE' && current?.rev > confirmedRev) row.blocked = true
    row.issue = { code: code ?? reason, id: op_id }
  }
  return { known, writable, subjects }
}

export function readQuickTags(db, scope) {
  return runStorageTransaction(db, ['localLogin', ...CLASS_WRITE_STORES, ...extraStores], 'readonly',
    tx => readQuickTagsInTransaction(tx, scope))
}

const sameTags = (left, right) => left === right || (Array.isArray(left) && Array.isArray(right) &&
  left.length === right.length && left.every((value, index) => value === right[index]))
const sameBasis = (left, right) => left && right && (
  Object.hasOwn(left, 'rev') ? left.rev === right.rev : left.after_op === right.after_op
)

export function queueQuickTags(db, scope, subject, tags, basis, active) {
  if (!basis?.expect) return Promise.resolve({ kind: 'unavailable' })
  return createOperation(db, scope, quickTagsSave, { subject, tags, expect: basis.expect }, {
    extraStores,
    now: Date.now,
    randomUUID: () => crypto.randomUUID(),
    async checkCreateInTransaction(tx) {
      const fresh = (await readQuickTagsInTransaction(tx, scope)).subjects[subject]
      if (!active() || !fresh || !sameBasis(basis.expect, fresh.expect)) return { kind: 'stale' }
      if (fresh.blocked) return { kind: 'unavailable' }
      if (sameTags(fresh.tags, tags)) return { kind: 'unchanged' }
    },
    afterCreateInTransaction() {
      if (!active()) throw new StorageError('STALE_LOGIN', '操作已停止')
    },
  })
}
