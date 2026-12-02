import { listConfirmedRowsInTransaction } from '../../data/confirmed-data.js'
import { createTransport, createMemoryRelayPassStore } from '../../net/transport.js'
import {
  getClassStateInTransaction, requestResult, runStorageTransaction,
} from '../../storage/queue-storage.js'
import { demoClassId } from './demo-class.js'

export const demoServerTime = () => new Date().toISOString()

async function readDemoBackup(db, scope, signal) {
  return runStorageTransaction(db, ['confirmedRows', 'classState', 'readTransactions'], 'readonly', async tx => {
    const { accountId, classId } = scope
    const prefix = [accountId, classId]
    const range = IDBKeyRange.bound(prefix, [...prefix, []], false, true)
    const [state, rows, transactions] = await Promise.all([
      getClassStateInTransaction(tx, scope),
      listConfirmedRowsInTransaction(tx, scope),
      requestResult(tx.objectStore('readTransactions').getAll(range)),
    ])
    const exported_at = demoServerTime()
    for (const item of transactions) {
      delete item.accountId
      delete item.classId
    }
    return {
      export_v: 1, exported_at, server_time: exported_at, class_id: classId, class_seq: state.appliedSeq,
      rows: rows.filter(row => row.value).map(({ entity, key, rev, value }) => ({ entity, key, rev, value })),
      transactions, effects: [], rule_versions: [],
    }
  }, { signal })
}

function relayFixture(url, signal) {
  const backendOrigin = new URL(url).origin
  return createTransport({
    backendOrigin, gasUrl: url, relayPassStore: createMemoryRelayPassStore(),
    clock: { now: Date.now, setTimeout, clearTimeout },
    fetch: (url, options) => {
      signal.throwIfAborted()
      return fetch(url, { ...options, signal: AbortSignal.any([signal, options.signal]) })
    },
  })
}

export function createBackupTransport({ db, scope, signal }) {
  if (globalThis.__pptTestBackupRelay) return relayFixture(globalThis.__pptTestBackupRelay, signal)
  if (!demoClassId(scope.login)) return null
  return {
    async send() {
      const backup = await readDemoBackup(db, scope, signal)
      return { kind: 'http', via: 'direct', status: 200, bodyText: JSON.stringify(backup) }
    },
  }
}
