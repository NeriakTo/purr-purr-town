import { classWriteMessages, classWritePolicy } from '../data/class-write-policy.js'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { subscribeDataChanged, notifyDataChanged } from '../app/data-access.js'
import { dialogStack } from '../app/dialog-stack.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { createOperationBatch, projectors } from '../ops/index.js'
import { assessmentEntity, saveAssessmentType } from '../ops/comment-assessment.definitions.js'
import { commentKey } from '../ops/comment.definitions.js'
import { getLocalSessionState } from '../session/session.js'
import {
  deleteNeedsAttentionInTransaction, getClassStateInTransaction, getDraftInTransaction, getLocalLoginInTransaction,
  listNeedsAttentionInTransaction, listOperationsInTransaction, requestResult,
  runStorageTransaction, saveDraftInTransaction, serializeEntityKey, StorageError,
} from '../storage/queue-storage.js'
import { assessmentVersion } from './comment-model.js'
import { planCommentImport } from './comment-import-plan.js'
import { readQuickTagsInTransaction } from './comment-quick-tags-storage.js'

const stores = ['localLogin', 'confirmedRows', 'queuedOps', 'classState', 'needsAttention', 'readOperations', 'checkInDrafts', 'accountSettings']
const knownMissingAt = state => Number.isSafeInteger(state.readSyncedSeq) && state.readSyncedSeq >= state.seenSeq

export const activeCommentClass = (db, scope) => {
  const current = appStore.getState()
  return current.db === db && current.scope === scope && current.login?.accountId === scope.accountId &&
    getLocalSessionState(current.login, Date.now()) === 'valid'
}

export function readCommentData(db, scope) {
  return runStorageTransaction(db, stores, 'readonly', async tx => {
    const range = IDBKeyRange.bound([scope.accountId, scope.classId], [scope.accountId, scope.classId, []], false, true)
    const [login, state, confirmed, queued, attention, stream, drafts] = await Promise.all([
      getLocalLoginInTransaction(tx), getClassStateInTransaction(tx, scope), listConfirmedRowsInTransaction(tx, scope),
      listOperationsInTransaction(tx, scope), listNeedsAttentionInTransaction(tx, scope),
      requestResult(tx.objectStore('readOperations').getAll(range)),
      requestResult(tx.objectStore('checkInDrafts').getAll(range)),
    ])
    if (login?.accountId !== scope.accountId || getLocalSessionState(login, Date.now()) !== 'valid') return null
    const operations = withLocalClassCreation(queued, state)
    return {
      state, confirmed, queued, writeReason: classWritePolicy(state, confirmed.find(row => row.entity === 'class'), queued).reason, attention: attention.filter(({ operation }) => operation.type.startsWith('comment.')),
      quickTags: await readQuickTagsInTransaction(tx, scope),
      assessmentAttention: attention.filter(({ operation }) => operation.type === saveAssessmentType),
      stream, drafts,
      rows: projectRows(confirmed, operations, projectors).rows,
      knownMissing: knownMissingAt(state),
      classroomName: confirmed.find(row => row.entity === 'class' && row.key.class_id === scope.classId)?.value?.name ??
        state.classSummary?.name ?? '',
    }
  })
}

export function watchCommentClass(db, scope, parent) {
  let timer
  function check() {
    clearTimeout(timer)
    if (!activeCommentClass(db, scope)) {
      dialogStack.closeTree(parent())
      return
    }
    const expiry = Date.parse(appStore.getState().login.expiresAt)
    timer = setTimeout(check, Math.min(2_147_483_647, Math.max(1, expiry - Date.now() + 1)))
  }
  const stop = appStore.subscribe(check)
  check()
  return () => {
    clearTimeout(timer)
    stop()
  }
}

export { subscribeDataChanged }

export function publishCommentChange() {
  notifyDataChanged()
  getSyncRuntime()?.wake()
}

async function adoptSuggestionInTransaction(tx, scope, operation, requestId) {
  const { accountId, classId } = scope
  const { student_id: studentId, semester } = operation.payload
  const draftId = JSON.stringify(['comment-suggestion', studentId, semester, requestId])
  const previous = await getDraftInTransaction(tx, scope, draftId)
  if (previous?.operationId) {
    const key = serializeEntityKey({ student_id: studentId, semester })
    const [queued, committed, row] = await Promise.all([
      requestResult(tx.objectStore('queuedOps').get(previous.operationId)),
      requestResult(tx.objectStore('readOperations').get([accountId, classId, previous.operationId])),
      requestResult(tx.objectStore('confirmedRows').get([accountId, classId, 'comment', key])),
    ])
    if (queued || committed || row?.last_op_id === previous.operationId) {
      throw new StorageError('COMMENT_ADOPTION_EXISTS', '建議稿已有採用操作')
    }
  }
  await saveDraftInTransaction(tx, scope, draftId, {
    kind: 'comment-suggestion', studentId, semester, requestId, operationId: operation.op_id,
  })
}

async function requireAssessmentBasis(tx, scope, { payload, op_id, expect }) {
  const entityKey = serializeEntityKey(commentKey(payload))
  const [state, row, operations] = await Promise.all([
    getClassStateInTransaction(tx, scope),
    requestResult(tx.objectStore('confirmedRows').get([scope.accountId, scope.classId, assessmentEntity, entityKey])),
    listOperationsInTransaction(tx, scope),
  ])
  const queued = operations.filter(op => op.type === saveAssessmentType && op.op_id !== op_id &&
    op.payload.student_id === payload.student_id && op.payload.semester === payload.semester)
  const [projected] = projectRows(row ? [row] : [], queued, projectors).rows
  const current = assessmentVersion(row, projected, knownMissingAt(state))
  const sameBasis = current && (Object.hasOwn(expect, 'rev') ? expect.rev === current.rev :
    expect.after_op === (current.after_op ?? row?.last_op_id))
  if (!sameBasis) throw new StorageError('ASSESSMENT_STALE', '評量資料已有更新')
}

export const localAssessmentStale = Symbol('ASSESSMENT_STALE')

export async function queueComment(db, scope, type, input, active, { replacement, suggestion, reportAssessmentStale } = {}) {
  if (!active()) return null
  const result = await createOperationBatch(db, scope, [{ type, input }], {
    randomUUID() {
      if (!active()) throw new StorageError('LOGIN_REQUIRED', '操作已停止')
      return globalThis.crypto.randomUUID()
    },
    now: Date.now,
    extraStores: [...(replacement ? ['needsAttention'] : []), ...(suggestion ? ['checkInDrafts', 'readOperations'] : [])],
    async afterCreateInTransaction(tx, _scope, [operation]) {
      if (type === saveAssessmentType) await requireAssessmentBasis(tx, scope, operation)
      const login = await getLocalLoginInTransaction(tx)
      if (!active() || login?.accountId !== scope.accountId || getLocalSessionState(login, Date.now()) !== 'valid') {
        throw new StorageError('LOGIN_REQUIRED', '操作已停止')
      }
      if (replacement) await deleteNeedsAttentionInTransaction(tx, scope, replacement)
      if (suggestion) await adoptSuggestionInTransaction(tx, scope, operation, suggestion)
    },
  })
  if (reportAssessmentStale && result.code === 'ASSESSMENT_STALE') return localAssessmentStale
  if (result.kind !== 'created') return result.code === 'COMMENT_ADOPTION_EXISTS' ? false : null
  publishCommentChange()
  return result.operations[0]
}

export async function queueSchoolCommentImport(db, scope, fileRows, checked, reviewed, active, signal) {
  const valid = () => active() && !signal?.aborted
  if (!valid()) return { kind: 'inactive' }
  let transaction
  const abort = () => {
    try {
      transaction?.abort()
    } catch (error) {
      if (error.name !== 'InvalidStateError') throw error
    }
  }
  const guard = () => {
    if (!valid()) throw new StorageError('COMMENT_IMPORT_INACTIVE', '操作已停止')
  }
  try {
    const data = await readCommentData(db, scope)
    if (!data || !valid()) return { kind: 'inactive' }
    if (data.writeReason) return { kind: 'stale' }
    const latest = planCommentImport(fileRows, data, scope, checked)
    if (reviewed.fingerprint !== latest.fingerprint) return { kind: 'stale' }
    const result = await createOperationBatch(db, scope, latest.items, {
      randomUUID() {
        guard()
        return globalThis.crypto.randomUUID()
      },
      now: Date.now,
      async afterCreateInTransaction(tx, _scope, operations) {
        transaction = tx
        signal?.addEventListener('abort', abort, { once: true })
        guard()
        const [login, state, confirmed, queued] = await Promise.all([
          getLocalLoginInTransaction(tx), getClassStateInTransaction(tx, scope),
          listConfirmedRowsInTransaction(tx, scope), listOperationsInTransaction(tx, scope),
        ])
        guard()
        if (login?.accountId !== scope.accountId || getLocalSessionState(login, Date.now()) !== 'valid') {
          throw new StorageError('COMMENT_IMPORT_INACTIVE', '操作已停止')
        }
        const omitted = new Set(operations.map(operation => operation.op_id))
        const preceding = queued.filter(operation => !omitted.has(operation.op_id))
        const current = {
          state, confirmed, queued: preceding, knownMissing: knownMissingAt(state),
          rows: projectRows(confirmed, preceding, projectors).rows,
          classroomName: confirmed.find(row => row.entity === 'class' && row.key.class_id === scope.classId)?.value?.name ??
            state.classSummary?.name ?? '',
        }
        if (planCommentImport(fileRows, current, scope, checked).fingerprint !== reviewed.fingerprint) {
          throw new StorageError('COMMENT_IMPORT_STALE', '核對資料已有更新')
        }
      },
    })
    if (result.kind === 'created') {
      publishCommentChange()
      return result
    }
    if (result.code === 'COMMENT_IMPORT_STALE' || classWriteMessages[result.code]) return { kind: 'stale' }
    if (result.code === 'COMMENT_IMPORT_INACTIVE' || !valid()) return { kind: 'inactive' }
    return { kind: 'failed' }
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}
