import { expect, it } from 'vitest'
import { planImport } from '../../../server/db-v2/import/plan.js'
import { convertForImport, importOptions, importSource, importStudent } from '../../../server/db-v2/test-support/import-fixtures.js'
import { taskName } from '../today/today-model.js'
import { makeCheckinSnapshot } from '../checkin/checkin-snapshot.js'
import { splitSubmitBatches } from './batches.js'
import { encodeRelayRequest } from './relay-envelope.js'

const maxRequestBytes = 512 * 1024
const studentCount = 100
const date = '2026-09-01'
const createdAt = date + 'T01:00:00.000Z'
const classId = '00000000-0000-4000-8000-000000000001'
const taskId = '00000000-0000-4000-8000-000000000002'
const relayPass = '測試"\\通行碼'
const uuid = (namespace, index) => '00000000-0000-4000-8000-' + namespace + String(index).padStart(11, '0')
const byteLength = text => new TextEncoder().encode(text).length

function measureBody(bodyText) {
  return {
    direct: byteLength(bodyText),
    gas: byteLength(encodeRelayRequest({
      path: '/api/v2/ops', token: '0'.repeat(64), relayPass, bodyText,
    })),
  }
}

const testName = index => '測試' + String(index + 1).padStart(2, '0')
const testStudents = Array.from({ length: studentCount }, (_, index) => ({
  student_id: uuid(1, index),
  seat: index + 1,
  name: testName(index),
}))

function sampleRound(title, students = testStudents, ids = { classId, taskId }) {
  const { classId, taskId } = ids
  const originals = students.slice(0, -1).map((student, index) => ({
    op_id: uuid(2, index),
    ...student,
    mark: 'on_time',
    automatic: true,
    before: 'pending',
    estimated_deduction: 0,
  }))
  const roundId = originals[0].op_id
  const snapshot = {
    v: 1,
    round_id: roundId,
    task_id: taskId,
    title,
    view_date: date,
    device_created_at: createdAt,
    originals,
    skipped: [{ ...students.at(-1), reason: 'PROPOSAL_PENDING' }],
  }
  const operations = originals.map(({ op_id, student_id }, index) => ({
    v: 1,
    batch_id: roundId,
    op_id,
    type: 'submission.set_status',
    payload: { task_id: taskId, student_id, status: 'on_time', only_if_no_proposal: true },
    expect: { rev: 1 },
    client_time: createdAt,
    client_seq: index + 1,
  }))
  return { classId, snapshot, operations }
}

function localRound(snapshot, classId) {
  return {
    classId, title: snapshot.title, roundId: snapshot.round_id, batchId: snapshot.round_id, taskId: snapshot.task_id, date,
    rows: snapshot.originals.map(row => ({
      opId: row.op_id, studentId: row.student_id, seat: row.seat, name: row.name,
      mark: row.mark, automatic: row.automatic, before: row.before, estimatedDeduction: row.estimated_deduction,
    })),
    skipped: [{ studentId: snapshot.skipped[0].student_id, seat: snapshot.skipped[0].seat,
      name: snapshot.skipped[0].name, reason: '學生點收待確認' }],
  }
}

function measureRound(title) {
  const { classId, snapshot, operations } = sampleRound(title)
  const queued = operations.map(operation => ({ ...operation, checkinRound: snapshot }))
  const { bodies, blocked } = splitSubmitBatches({ classId, operations: queued, relayPass })
  expect(blocked).toBeNull()
  const envelopes = bodies.map(JSON.parse)
  expect(envelopes.map(envelope => envelope.checkin_round)).toEqual([snapshot, snapshot])
  const segments = envelopes.map(envelope => ({
    operations: envelope.ops.length,
    ...measureBody(JSON.stringify(envelope)),
  }))
  expect(segments.map(segment => segment.operations)).toEqual([50, 49])

  const first = envelopes[0]
  const single = measureBody(JSON.stringify({ ...first, ops: first.ops.slice(0, 1) }))
  return { snapshot: byteLength(JSON.stringify(snapshot)), segments, single }
}

it('量測百人名冊的完整快照在兩段直接與轉送請求中的大小', () => {
  const shortTitle = measureRound('測試作業1')
  const limitTitle = measureRound('測試作業1' + '"'.repeat(4091))
  console.info(JSON.stringify({ shortTitle, limitTitle }))
  for (const segment of [...shortTitle.segments, ...limitTitle.segments]) {
    expect(segment.direct).toBeLessThanOrEqual(maxRequestBytes)
    expect(segment.gas).toBeLessThanOrEqual(maxRequestBytes)
  }
})

it('匯入的超長標題截至資料庫字數上限，仍可分段送出完整名單', () => {
  const importedTitle = '測試作業1' + '測'.repeat(179_995)
  const source = importSource(testStudents.map(({ student_id, seat, name }) => importStudent(seat, { id: student_id, name })))
  source.data.logs = [{
    date,
    tasks: [{ id: taskId, title: importedTitle, type: '作業', createdAt: date, dueDate: date }],
    status: Object.fromEntries(source.data.students.map(({ id }) => [id, { [taskId]: false }])),
  }]
  const { errors, tasks: [task], submissions, students } = planImport(convertForImport(source), importOptions)
  expect(errors).toEqual([])
  expect(submissions).toHaveLength(studentCount)
  expect(submissions.every(row => row.assignment_active && row.status === 'pending')).toBe(true)
  expect(taskName(task)).toBe(importedTitle)

  const imported = sampleRound(
    taskName(task),
    students.map(({ student_id, seat_number: seat, name }) => ({ student_id, seat, name })),
    { classId: task.class_id, taskId: task.task_id },
  )
  const { snapshot, operations, classId } = imported
  const round = localRound(snapshot, classId)
  const checkinRound = makeCheckinSnapshot(round, operations, relayPass)
  expect(checkinRound).toEqual({ ...snapshot, title: importedTitle.slice(0, 4096) })
  const queued = operations.map(operation => ({ ...operation, checkinRound }))
  const { bodies, blocked } = splitSubmitBatches({ classId, operations: queued, relayPass })
  expect(blocked).toBeNull()
  expect(bodies.map(body => JSON.parse(body).ops.length)).toEqual([50, 49])
  expect(bodies.every(body => measureBody(body).gas <= maxRequestBytes)).toBe(true)
})


it('GAS 空間不足時把五十筆切小，每段都保留完整快照', () => {
  const originals = testStudents.slice(0, 50)
  const checkinRound = { round_id: uuid(2, 0), title: '測試' + '\\u0001'.repeat(4094), originals }
  const operations = originals.map(({ student_id }, index) => ({
    v: 1, type: 'submission.set_status', op_id: uuid(2, index), batch_id: checkinRound.round_id,
    client_time: createdAt, client_seq: index + 1, checkinRound,
    payload: { task_id: taskId, student_id, status: 'on_time', only_if_no_proposal: true }, expect: { rev: 1 },
  }))
  const ordinary = splitSubmitBatches({ classId, operations, relayPass })
  expect(ordinary.bodies).toHaveLength(1)
  const gas = measureBody(ordinary.bodies[0]).gas
  const padding = '測試' + 'z'.repeat(maxRequestBytes - gas + 100)
  const split = splitSubmitBatches({ classId, operations, relayPass: relayPass + padding })
  expect(split.blocked).toBeNull()
  expect(split.bodies.map(body => JSON.parse(body).ops.length)).toEqual([49, 1])
  for (const bodyText of split.bodies) {
    expect(JSON.parse(bodyText).checkin_round).toEqual(checkinRound)
    expect(byteLength(encodeRelayRequest({ path: '/api/v2/ops', token: '0'.repeat(64),
      relayPass: relayPass + padding, bodyText }))).toBeLessThanOrEqual(maxRequestBytes)
  }
})


it('建立門檻的 GAS 本文剛好能放下一筆時保留快照，再多一位元組則走原信封', () => {
  const { classId, snapshot, operations } = sampleRound(
    '測試' + '\u0001'.repeat(4094),
    testStudents.map(student => ({ ...student, name: '測試' + '\u0001'.repeat(498) })),
  )
  const first = { ...operations[0], checkinRound: snapshot }
  const { bodies: [bodyText] } = splitSubmitBatches({ classId, operations: [first] })
  // 兩位數 client_seq 的原筆會比第一筆多一個位元組。
  const singletonBytes = byteLength(encodeRelayRequest({
    path: '/api/v2/ops', token: '0'.repeat(64), relayPass: 'x', bodyText,
  })) + 1
  const room = 448 * 1024 - singletonBytes
  const round = localRound(snapshot, classId)
  expect(makeCheckinSnapshot(round, operations, 'x'.repeat(room + 1))).toEqual(snapshot)
  expect(makeCheckinSnapshot(round, operations, 'x'.repeat(room + 2))).toBeNull()
})

it('同批號的舊操作、護照更正及另一輪都不會混進點收快照信封', () => {
  const { classId, snapshot, operations: [first, second, third, fourth] } = sampleRound('測試作業1')
  const batch_id = null
  const nextSnapshot = { ...snapshot, round_id: fourth.op_id }
  const queued = [
    { ...first, batch_id, checkinRound: snapshot },
    { ...second, batch_id, type: 'op.undo', checkinRound: snapshot },
    { ...third, batch_id },
    { ...fourth, batch_id, checkinRound: nextSnapshot },
  ]
  const { bodies, blocked } = splitSubmitBatches({ classId, operations: queued })
  expect(blocked).toBeNull()
  const requests = bodies.map(JSON.parse)
  expect(requests.map(({ ops }) => ops.map(({ op_id }) => op_id))).toEqual([
    [first.op_id], [second.op_id, third.op_id], [fourth.op_id],
  ])
  expect(requests.map(body => body.checkin_round)).toEqual([snapshot, undefined, nextSnapshot])
})
