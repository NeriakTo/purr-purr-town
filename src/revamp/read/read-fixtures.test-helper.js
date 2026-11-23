import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { vi } from 'vitest'
import classes from '../../../docs/revamp/frontend-queue/samples/read-classes.json'
import beforeExport from '../../../docs/revamp/frontend-queue/samples/read-classes-before-export.json'
import state from '../../../docs/revamp/frontend-queue/samples/read-state.json'
import operations from '../../../docs/revamp/frontend-queue/samples/read-state-cursor-operations.json'
import transactions from '../../../docs/revamp/frontend-queue/samples/read-state-cursor-transactions.json'
import full from '../../../docs/revamp/frontend-queue/samples/read-changes-full.json'
import incremental from '../../../docs/revamp/frontend-queue/samples/read-changes-incremental.json'
import backup from '../../../docs/revamp/frontend-queue/samples/read-export.json'
import requestError from '../../../docs/revamp/frontend-queue/samples/request-error.json'
import { openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'

export { classes, beforeExport, state, full, incremental, backup, requestError }
export const scope = { accountId: '測試帳號', classId: classes.classes[0].class_id }
export const login = { accountId: scope.accountId, token: '  測試假權杖  ' }
export const now = () => Date.parse('2026-11-30T08:00:00.000Z')
export const transactionPage = { ...transactions, next: null }
export const operationPage = { ...operations, next: null }
export const pages = [transactionPage, operationPage]
export const singlePage = {
  ...state,
  transactions: { ...state.transactions, next: null },
  operations: { ...state.operations, next: null },
}
export const lost = { kind: 'lost', via: 'direct', reason: '測試回應遺失' }

export function http(body, status = 200) {
  return { kind: 'http', via: 'direct', status, bodyText: JSON.stringify(body) }
}

export function connection(...responses) {
  return { send: vi.fn(async () => {
    const response = await responses.shift()
    return response?.kind ? response : http(response)
  }) }
}

export function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

export async function testDatabase() {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, login)
  return db
}
