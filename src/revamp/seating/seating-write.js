import { classWritePolicy } from '../data/class-write-policy.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { createOperationBatch, projectors } from '../ops/index.js'
import { getLocalSessionState } from '../session/session.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listOperationsInTransaction,
  runStorageTransaction, StorageError,
} from '../storage/queue-storage.js'
import { normalizeSeating, removeOverlappingObjects } from './seating-model.js'

const type = 'seating.save'
const stores = ['localLogin', 'confirmedRows', 'queuedOps', 'classState']

export function seatingBasis(row, confirmedMissing) {
  if (row?.incomplete) return null
  const confirmedRev = row?.rev ?? (confirmedMissing ? 0 : null)
  const previous = row?.pendingOperations?.at(-1)?.op_id
  if (!previous && confirmedRev === null) return null
  return {
    value: normalizeSeating(row?.value ?? {}),
    expect: previous ? { after_op: previous } : { rev: confirmedRev },
    confirmedRev,
    lastOpId: row?.last_op_id,
  }
}

export function comparable(value) {
  return JSON.stringify(value, (_, entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry)
}

function sameExpect(left, right) {
  return left.rev === right.rev && left.after_op === right.after_op
}

export function sameSeatingBasis(before, latest, receipt) {
  if (!before || !latest || comparable(before.value) !== comparable(latest.value)) return false
  if (sameExpect(before.expect, latest.expect)) return true
  const previous = before.expect.after_op
  if (!previous || latest.expect.after_op || receipt?.status !== 'committed' || receipt.op_id !== previous) return false
  if (receipt.code === 'NOOP') return latest.confirmedRev === before.confirmedRev
  return latest.lastOpId === previous
}

async function readInTransaction(tx, scope, exclude) {
  const [login, confirmed, queued, state] = await Promise.all([
    getLocalLoginInTransaction(tx), listConfirmedRowsInTransaction(tx, scope),
    listOperationsInTransaction(tx, scope), getClassStateInTransaction(tx, scope),
  ])
  if (login?.accountId !== scope.accountId || getLocalSessionState(login, Date.now()) !== 'valid') return null
  const operations = exclude ? queued.filter(operation => operation.op_id !== exclude) : queued
  const projected = withLocalClassCreation(operations, state)
  const { rows } = projectRows(confirmed, projected, projectors)
  const classroom = rows.find(row => row.entity === 'class' && row.key.class_id === scope.classId)
  const seating = rows.find(row => row.entity === 'seating' && row.key.class_id === scope.classId)
  const confirmedMissing = state.readSyncedSeq !== undefined && state.readSyncedSeq >= state.seenSeq
  const studentRows = rows.filter(row => row.entity === 'student' && !row.incomplete && row.value)
  const studentOf = ({ key, value }) => ({ id: key.student_id, seat: value.seat_number, name: value.name, avatar: value.avatar })
  const roster = studentRows.filter(row => row.value.enrollment_status === 'enrolled').map(studentOf)
    .sort((left, right) => left.seat - right.seat)
  const reserved = studentRows.filter(row => row.value.enrollment_status !== 'enrolled').map(studentOf)
  return {
    base: seatingBasis(seating, confirmedMissing || state.notCreated),
    notCreated: state.notCreated,
    writeReason: classWritePolicy(state, confirmed.find(row => row.entity === 'class'), queued).reason,
    classroomName: classroom?.value?.name ?? state.classSummary?.name ?? '',
    students: new Map(roster.map(student => [student.id, student])),
    reservedStudents: new Map(reserved.map(student => [student.id, student])),
  }
}

export function readSeating(db, scope) {
  return runStorageTransaction(db, stores, 'readonly', tx => readInTransaction(tx, scope))
}

export async function saveSeating(db, scope, base, value, isActive, getReceipt) {
  if (!isActive()) return { code: 'SEATING_INACTIVE' }
  const current = await readSeating(db, scope)
  if (current?.notCreated) return { code: 'CLASS_NOT_CREATED' }
  if (!current?.base) return { code: 'SEATING_READ_FAILED' }
  const receipt = () => getReceipt(base.expect.after_op)
  if (!sameSeatingBasis(base, current.base, receipt())) return { code: 'SEATING_STALE' }

  const { value: payload } = removeOverlappingObjects(value)
  return createOperationBatch(db, scope, [{ type, input: { ...payload, expect: current.base.expect } }], {
    now: Date.now,
    randomUUID: () => globalThis.crypto.randomUUID(),
    async afterCreateInTransaction(tx, batchScope, [operation]) {
      const latest = await readInTransaction(tx, batchScope, operation.op_id)
      if (!isActive() || !latest) throw new StorageError('SEATING_INACTIVE', '座位表已離開目前班級')
      if (!latest.base) throw new StorageError('SEATING_READ_FAILED', '座位表讀取不完整')
      if (!sameSeatingBasis(base, latest.base, receipt()) || !sameExpect(current.base.expect, latest.base.expect)) {
        throw new StorageError('SEATING_STALE', '座位表版本已變更')
      }
    },
  })
}
