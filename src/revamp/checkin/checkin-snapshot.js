import { fitsCheckinRound } from '../net/batches.js'
import { InvalidOperationInput, newEntityId, requireText } from '../ops/validation.js'
import { MARKS, SKIP_REASONS, STATUSES } from './checkin-model.js'

const MAX_ROWS = 4096
const MAX_JSONB_BYTES = 512 * 1024
const marks = new Set(['on_time', ...MARKS])
const skipCodes = new Map(Object.entries(SKIP_REASONS).map(([code, label]) => [label, code]))
skipCodes.set('學生點收待確認', 'PROPOSAL_PENDING')
const encoder = new TextEncoder()

function shorten(text, limit) {
  if (typeof text !== 'string' || text.length <= limit) return text
  let length = 0
  for (const letter of text) {
    if (limit-- === 0) return text.slice(0, length)
    length += letter.length
  }
  return text
}

function identity({ studentId, seat, name }) {
  requireText(studentId, 'student_id', 1, 512)
  const shortened = shorten(name, 500)
  requireText(shortened, 'name', 0, 500)
  return { student_id: studentId, seat: seat ?? null, name: shortened }
}

function validDay(day) {
  if (typeof day !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day) || day.startsWith('0000')) return false
  const date = new Date(day)
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day)
}

function jsonbBytes(snapshot) {
  const compact = JSON.stringify(snapshot)
  let spaces = 0
  // jsonb::text 會在字串外的逗號及冒號後加一個空白。固定物件的鍵排序不影響大小。
  for (const [token] of compact.matchAll(/"(?:\\.|[^"\\])*"|[:,]/g)) {
    if (token.length === 1) spaces++
  }
  return encoder.encode(compact).length + spaces
}

function validSeatsAndStudents({ originals, skipped }) {
  const studentIds = new Set()
  for (const { student_id, seat } of [...originals, ...skipped]) {
    if (studentIds.has(student_id) ||
        (seat !== null && (!Number.isInteger(seat) || seat < -2147483648 || seat > 2147483647))) return false
    studentIds.add(student_id)
  }
  return true
}

export function makeCheckinSnapshot(round, operations, relayPass) {
  const { classId, roundId, taskId, date: viewDate, batchId, rows, skipped = [] } = round
  if (!rows.length || rows.length + skipped.length > MAX_ROWS || operations.length !== rows.length ||
      batchId !== (rows.length === 1 ? null : roundId) || rows[0].opId !== roundId ||
      !validDay(viewDate) || classId.length > 512) return null
  const deviceCreatedAt = operations[0].client_time
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/.test(deviceCreatedAt) ||
      !validDay(deviceCreatedAt.slice(0, 10)) || !Number.isFinite(Date.parse(deviceCreatedAt))) return null

  try {
    requireText(classId, 'class_id', 1, 512)
    requireText(taskId, 'task_id', 1, 512)
    const title = shorten(round.title, 4096)
    requireText(title, 'title', 1, 4096)

    const opIds = new Set()
    const originals = rows.map(row => {
      const { opId, mark, automatic, before, estimatedDeduction } = row
      newEntityId(() => opId, 'op_id')
      opIds.add(opId)
      return { op_id: opId, ...identity(row), mark, automatic, before, estimated_deduction: estimatedDeduction }
    })
    const snapshot = {
      v: 1, round_id: roundId, task_id: taskId, title, view_date: viewDate, device_created_at: deviceCreatedAt, originals,
      skipped: skipped.map(row => ({ ...identity(row), reason: skipCodes.get(row.reason) })),
    }
    if (opIds.size !== originals.length || !validSeatsAndStudents(snapshot) ||
        snapshot.skipped.some(row => !row.reason) || !originals.every((row, index) => validOriginal(row, operations[index], snapshot, batchId)) ||
        jsonbBytes(snapshot) > MAX_JSONB_BYTES) return null
    return fitsCheckinRound({ classId, operations, checkinRound: snapshot, relayPass }) ? snapshot : null
  } catch (error) {
    if (error instanceof InvalidOperationInput) return null
    throw error
  }
}

function validOriginal(row, op, snapshot, batchId) {
  const { mark, automatic, before, estimated_deduction: amount } = row
  const { task_id, student_id, status, only_if_no_proposal = false } = op.payload
  return marks.has(mark) && typeof automatic === 'boolean' && (!automatic || mark === 'on_time') &&
    (Object.hasOwn(STATUSES, before) || before === 'unknown') &&
    (amount === null || (Number.isSafeInteger(amount) && amount >= 0)) &&
    op.type === 'submission.set_status' && op.v === 1 && op.op_id === row.op_id && op.batch_id === batchId &&
    task_id === snapshot.task_id && student_id === row.student_id && status === mark && only_if_no_proposal === automatic
}
