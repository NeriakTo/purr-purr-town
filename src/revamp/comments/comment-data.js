import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { subscribeDataChanged, notifyDataChanged } from '../app/data-access.js'
import { dialogStack } from '../app/dialog-stack.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { createOperationBatch, projectors } from '../ops/index.js'
import { getLocalSessionState } from '../session/session.js'
import {
  deleteNeedsAttentionInTransaction, getClassStateInTransaction, getLocalLoginInTransaction,
  listNeedsAttentionInTransaction, listOperationsInTransaction, requestResult,
  runStorageTransaction, saveDraftInTransaction, StorageError,
} from '../storage/queue-storage.js'

const stores = ['localLogin', 'confirmedRows', 'queuedOps', 'classState', 'needsAttention', 'readOperations', 'checkInDrafts']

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
    return {
      state, confirmed, queued, attention: attention.filter(({ operation }) => operation.type.startsWith('comment.')),
      stream, drafts,
      rows: projectRows(confirmed, queued, projectors).rows,
      knownMissing: Number.isSafeInteger(state.readSyncedSeq) && state.readSyncedSeq >= state.seenSeq,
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

export async function queueComment(db, scope, type, input, active, { replacement, suggestion } = {}) {
  if (!active()) return null
  const result = await createOperationBatch(db, scope, [{ type, input }], {
    randomUUID() {
      if (!active()) throw new StorageError('LOGIN_REQUIRED', '操作已停止')
      return globalThis.crypto.randomUUID()
    },
    now: Date.now,
    extraStores: [...(replacement ? ['needsAttention'] : []), ...(suggestion ? ['checkInDrafts'] : [])],
    async afterCreateInTransaction(tx, _scope, [operation]) {
      const login = await getLocalLoginInTransaction(tx)
      if (!active() || login?.accountId !== scope.accountId || getLocalSessionState(login, Date.now()) !== 'valid') {
        throw new StorageError('LOGIN_REQUIRED', '操作已停止')
      }
      if (replacement) await deleteNeedsAttentionInTransaction(tx, scope, replacement)
      if (suggestion) {
        const { student_id: studentId, semester } = operation.payload
        const draftId = JSON.stringify(['comment-suggestion', studentId, semester, suggestion])
        await saveDraftInTransaction(tx, scope, draftId, {
          kind: 'comment-suggestion', studentId, semester, requestId: suggestion, operationId: operation.op_id,
        })
      }
    },
  })
  if (result.kind !== 'created') return null
  publishCommentChange()
  return result.operations[0]
}
