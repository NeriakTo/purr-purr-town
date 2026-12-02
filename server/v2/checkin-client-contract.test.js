import { randomUUID } from 'node:crypto'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { describe, expect, test, vi } from 'vitest'
import { openDraft, submitCheckin, updateDraft } from '../../src/revamp/checkin/checkin-storage.js'
import { planCheckin } from '../../src/revamp/checkin/checkin-model.js'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../../src/revamp/data/confirmed-data.js'
import { splitSubmitBatches } from '../../src/revamp/net/batches.js'
import { encodeRelayRequest } from '../../src/revamp/net/relay-envelope.js'
import { listOperations, openQueueDatabase, runStorageTransaction, saveLocalLogin } from '../../src/revamp/storage/queue-storage.js'
import { addSubmission, addTask } from '../db-v2/test-support/submissions.js'
import { createTestClass } from './test-support/fixtures.js'
import { sendOps, useOpsFixtures } from './test-support/ops.js'
import { sendRead } from './test-support/read.js'

const date = '2026-11-22'
const now = Date.parse(date + 'T01:00:00.000Z')
const title = '測試作業1' + '\u0001'.repeat(4090) + '🐾'
const name = '測試01' + '\u0001'.repeat(495) + '🐾'

async function prepareRound(fixture, { count, title, name, skip, seat = index => index + 1 }) {
  const { client, teacher } = fixture
  const { classId, studentIds } = await createTestClass(client, { owner: teacher, students: Array(count).fill('enrolled') })
  const taskId = await addTask(client, classId)
  const scope = { accountId: teacher.id, classId }
  const rows = [{ entity: 'task', key: { task_id: taskId }, rev: 1, value: { title, due_on: date, voided: false } }]
  for (const [index, studentId] of studentIds.entries()) {
    await addSubmission(client, { classId, taskId, studentId })
    rows.push(
      { entity: 'student', key: { student_id: studentId }, rev: 1,
        value: { name, seat_number: seat(index), enrollment_status: 'enrolled' } },
      { entity: 'submission', key: { task_id: taskId, student_id: studentId }, rev: 1,
        value: { status: 'pending', assignment_active: true } },
    )
  }
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: teacher.id })
    await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx => applyReadRowsInTransaction(tx, scope, rows))
    if (skip) {
      await openDraft(db, scope, taskId, date)
      const studentId = studentIds.at(-1)
      await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
        applyReadRowsInTransaction(tx, scope, [{
          entity: 'submission', key: { task_id: taskId, student_id: studentId }, rev: 2,
          value: { status: 'late', assignment_active: true },
        }]))
    }
    const { draft, model } = await openDraft(db, scope, taskId, date)
    const edited = await updateDraft(db, scope, taskId, draft.generation, { ...draft, marks: new Map([[studentIds[0], 'missing']]) })
    const result = await submitCheckin(db, scope, model, edited.generation, planCheckin(model, edited), {
      operationOptions: { now: () => now, randomUUID },
    })
    expect(result.kind).toBe('created')
    const queue = await listOperations(db, scope)
    const { bodies, blocked } = splitSubmitBatches({ classId, operations: queue, relayPass: '測試"\\通行碼' })
    expect(blocked).toBeNull()
    return { classId, taskId, studentIds, bodies, operationIds: result.handoff.operationIds, queue }
  } finally {
    db.close()
    vi.unstubAllGlobals()
  }
}

async function submit(fixture, body) {
  const response = await sendOps(fixture, body)
  expect(response.statusCode).toBe(200)
  const { receipts } = response.json()
  expect(receipts.map(({ status }) => status)).toEqual(JSON.parse(body).ops.map(() => 'committed'))
  return receipts
}

async function read(fixture, { classId, taskId }) {
  const response = await sendRead(fixture, 'checkin-round', { class_id: classId, task_id: taskId })
  expect(response.statusCode).toBe(200)
  return response.json()
}

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('來源機輪次提交及讀回', () => {
  const fixtureForTest = useOpsFixtures()
  const website = () => {
    const fixture = fixtureForTest()
    return { ...fixture, app: fixture.makeApp({ pool: fixture.database.createWebsitePool() }) }
  }

  test('百人長文字輪次分段與重送，資料庫按快照順序讀回原筆和略過者', async () => {
    const fixture = website()
    const sample = await prepareRound(fixture, { count: 100, title: title + '後', name: name + '後', skip: true })
    const [first, second] = sample.bodies.map(JSON.parse)
    expect([first.ops.length, second.ops.length]).toEqual([50, 49])
    const snapshot = first.checkin_round
    expect(snapshot).toMatchObject({
      v: 1, round_id: sample.operationIds[0], task_id: sample.taskId, title, view_date: date,
      device_created_at: new Date(now).toISOString(),
      originals: sample.operationIds.map((op_id, index) => ({
        op_id, student_id: sample.studentIds[index], mark: index === 0 ? 'missing' : 'on_time',
        name, seat: index + 1, automatic: index !== 0, before: 'pending', estimated_deduction: index === 0 ? null : 0,
      })),
      skipped: [{ student_id: sample.studentIds.at(-1), name, seat: 100, reason: 'CHANGED_DURING_CHECKIN' }],
    })
    expect(second.checkin_round).toEqual(snapshot)
    const { rows: [{ bytes }] } = await fixture.client.query('SELECT octet_length(($1::jsonb)::text) AS bytes', [snapshot])
    const segments = sample.bodies.map(bodyText => ({
      operations: JSON.parse(bodyText).ops.length,
      direct: Buffer.byteLength(bodyText),
      gas: Buffer.byteLength(encodeRelayRequest({ path: '/api/v2/ops', token: fixture.token,
        relayPass: '測試"\\通行碼', bodyText })),
    }))
    console.info(JSON.stringify({ jsonb: bytes, segments }))
    // 讓到達順序與原輪相反，確認查詢確實依原輪順序。
    await submit(fixture, sample.bodies[1])
    await submit(fixture, sample.bodies[0])
    const complete = await read(fixture, sample)
    expect(complete.round).toMatchObject({ ...snapshot, batch_id: first.batch_id })
    expect(complete.receipts.map(({ op_id }) => op_id)).toEqual(sample.operationIds)
    for (const body of sample.bodies) {
      expect((await submit(fixture, body)).every(receipt => receipt.replayed === true)).toBe(true)
    }
    expect(await read(fixture, sample)).toEqual(complete)
    const { rowCount } = await fixture.client.query('SELECT 1 FROM ppt.checkin_rounds WHERE class_id = $1', [sample.classId])
    expect(rowCount).toBe(1)
  }, 15000)

  test('座號超限的點收輪次沿原信封成立，讀回查無輪次', async () => {
    const fixture = website()
    const sample = await prepareRound(fixture, { count: 2, title: '測試作業1', name: '測試01', seat: () => 2147483648 })
    expect(sample.queue.map(operation => operation.checkinRound)).toEqual([null, null])
    expect(sample.bodies).toHaveLength(1)
    expect(JSON.parse(sample.bodies[0])).not.toHaveProperty('checkin_round')
    await submit(fixture, sample.bodies[0])
    expect(await read(fixture, sample)).toMatchObject({ round: null, receipts: [] })
  })

  test('GAS 預算放不下大輪次，分段原筆繼續成立並維持查無輪次', async () => {
    const fixture = website()
    const sample = await prepareRound(fixture, { count: 130, title, name, skip: true })
    expect(sample.queue.map(operation => operation.checkinRound)).toEqual(Array(129).fill(null))
    expect(sample.bodies.map(body => JSON.parse(body).ops.length)).toEqual([50, 50, 29])
    for (const body of sample.bodies) {
      expect(JSON.parse(body)).not.toHaveProperty('checkin_round')
      await submit(fixture, body)
    }
    expect(await read(fixture, sample)).toMatchObject({ round: null, receipts: [], class_seq: 129 })
  }, 15000)
})
