import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { CANCEL_ALREADY_SETTLED } from '../sender/cancellation.js'
import { countOtherAccountsInTransaction, requestResult } from '../storage/queue-storage.js'

export const CONNECTION_STORES = ['confirmedRows', 'readOperations', 'readTransactions', 'classState', 'deviceSettings']

const displayEntities = ['student', 'task', 'class', 'submission', 'correction', 'inventory_item', 'group', 'confirmation']

export async function readConnectionDetails(tx, scope, operations, records) {
  const prefix = [scope.accountId, scope.classId]
  const undoRecords = records.filter(record => record.operation.type === 'op.undo')
  const opIds = new Set(undoRecords.flatMap(record => [
    record.operation.payload.target_op_id, (record.receipt?.current ?? record.current)?.last_op_id,
  ]).filter(Boolean))
  const [entities, otherAccounts, knownOperations, relayPass, knownClass] = await Promise.all([
    Promise.all(displayEntities.map(entity => listConfirmedRowsByEntityInTransaction(tx, scope, entity))),
    countOtherAccountsInTransaction(tx, scope.accountId),
    Promise.all([...opIds].map(id => requestResult(tx.objectStore('readOperations').get([...prefix, id])))),
    requestResult(tx.objectStore('deviceSettings').get('relay_pass')),
    requestResult(tx.objectStore('classState').get(prefix)),
  ])
  const originals = new Map(knownOperations.filter(Boolean).map(op => [op.op_id, op]))
  const results = records.filter(record => record.reason === CANCEL_ALREADY_SETTLED && record.operation.type !== 'submission.propose')
  for (const record of results) originals.set(record.op_id, record.operation)
  const transactionStudents = new Set(undoRecords.flatMap(record => {
    const original = originals.get(record.operation.payload.target_op_id)
    return original?.payload?.student_id ? [original.payload.student_id] : []
  }))
  const transactions = await Promise.all([...transactionStudents].map(studentId => {
    const key = [...prefix, studentId]
    const range = IDBKeyRange.bound(key, [...key, []], false, true)
    return requestResult(tx.objectStore('readTransactions').index('byStudentTime').getAll(range))
  }))
  return {
    operations, results, otherAccounts, originals,
    entities: Object.fromEntries(displayEntities.map((entity, index) => [entity, entities[index]])),
    transactions: transactions.flat(), hasRelayPass: Boolean(relayPass), notCreated: knownClass?.notCreated === true,
    rosterReadSeq: knownClass?.readSyncedSeq ?? 0,
  }
}
