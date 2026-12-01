import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { readDeliveryIssues } from '../attention/delivery-issues.js'
import { applyReadRowsInTransaction, applyReceiptInTransaction } from '../data/confirmed-data.js'
import { createOperation, describeTargets, projectors } from '../ops/index.js'
import {
  listOperations, openQueueDatabase, removeOperationInTransaction, runStorageTransaction, saveClassState, saveLocalLogin,
} from '../storage/queue-storage.js'
import { assessmentFieldOrder, behaviorGroups, behaviorRatings, recordFields } from './comment-assessment-fields.js'
import { queueComment, readCommentData } from './comment-data.js'
import { buildComments } from './comment-model.js'
import { emptyFields, expectedFields, expectedGroups, expectedKeys, expectedRatingKeys, expectedRecords, ratings } from './comment-assessment.test-helper.js'

const type = 'comment_assessment.save'
const entity = 'comment_assessment'
const scope = { accountId: '測試教師', classId: '測試班' }
const other = { ...scope, classId: '測試乙班' }
const key = { student_id: '測試01', semester: '115-1' }
const student = { entity: 'student', key: { student_id: key.student_id }, rev: 1,
  value: { name: '測試01', seat_number: 1, enrollment_status: 'enrolled' } }
const currentTerm = { entity: 'setting', key: { key: 'currentSemester' }, rev: 1, value: { value: key.semester } }
const assessment = (value, rev = 1, target = key) => ({ entity, key: target, rev, value })
const options = { randomUUID: () => crypto.randomUUID(), now: Date.now }

async function withDatabase(run) {
  const factory = new IDBFactory()
  const db = await openQueueDatabase({ factory })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId, expiresAt: new Date(Date.now() + 60000).toISOString() })
    await run(db, factory)
  } finally {
    db.close()
  }
}

function load(db, where, rows) {
  return runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite',
    tx => applyReadRowsInTransaction(tx, where, rows))
}

function settle(db, op, receipt) {
  return runStorageTransaction(db, ['localLogin', 'classState', 'confirmedRows', 'queuedOps', 'queuedTargets', 'needsAttention'],
    'readwrite', async tx => {
      await applyReceiptInTransaction(tx, scope, receipt)
      await removeOperationInTransaction(tx, scope, op.op_id,
        receipt.status === 'rejected' ? { code: receipt.code } : undefined)
    })
}

async function model(db, where = scope, semester = key.semester) {
  return buildComments({ ...await readCommentData(db, where), semester })
}

test('欄位標籤、評等與 35 欄順序逐一對照正本', () => {
  expect(behaviorGroups.map(g => [g.key, g.label, g.items.map(item => item.label)])).toEqual(expectedGroups)
  expect(behaviorGroups.flatMap(g => g.items.map(item => item.key))).toEqual(expectedRatingKeys)
  expect(behaviorGroups.map(g => g.suggestionKey)).toEqual(expectedGroups.map(([group]) => group + '_suggestion'))
  expect(recordFields.map(f => [f.key, f.label])).toEqual(expectedRecords)
  expect(behaviorRatings).toEqual(ratings)
  expect(assessmentFieldOrder).toEqual(expectedKeys)
})

test('正式定義可分別寫入、投影與清空 35 欄，保留多行與四個評等', () => withDatabase(async db => {
  for (const field of expectedKeys) {
    for (const value of [expectedFields[field], '']) {
      const input = { ...key, expect: { rev: 0 }, [field]: value }
      const { kind, operation } = await createOperation(db, scope, type, input, options)
      expect(kind).toBe('created')
      expect(operation.payload).toEqual({ ...key, [field]: value })
      expect(describeTargets(operation).targets).toEqual([{ entity, key }])
      expect(projectors[type](operation)).toEqual([{ entity, key, value: { [field]: value } }])
    }
  }
}))

test.each([
  ['無差異', {}], ['陌生鍵', { respect_1: '待改進', extra: '' }], ['評等錯誤', { respect_1: '符合' }],
  ['非文字評等', { respect_1: null }], ['非文字建議', { respect_suggestion: 1 }],
  ['非文字紀錄', { group_activity: [] }], ['缺學生', { student_id: undefined, group_activity: '' }],
  ['錯學期', { semester: '115-3', group_activity: '' }], ['空位元字元', { group_activity: '測試\u0000' }],
  ['不完整代理對', { group_activity: '\uD800' }], ['缺版號', { expect: undefined, group_activity: '' }],
  ['版本混用', { expect: { rev: 0, after_op: '測試' }, group_activity: '' }],
])('正式定義拒絕%s', (_name, fields) => withDatabase(async db => {
  expect(await createOperation(db, scope, type, { ...key, expect: { rev: 0 }, ...fields }, options))
    .toMatchObject({ kind: 'invalid_input' })
  expect(await listOperations(db, scope)).toEqual([])
}))

test('多位元與 JSON 逸出字元以既有 63 KiB 待送上限計算', () => withDatabase(async db => {
  const bytes = new TextEncoder()
  const overhead = bytes.encode(JSON.stringify({ ...key, group_activity: '' })).length
  const head = '\n測a'.repeat(Math.floor((63 * 1024 - overhead) / 6))
  const fit = head + 'x'.repeat(63 * 1024 - overhead - bytes.encode(JSON.stringify(head)).length + 2)
  expect(await createOperation(db, scope, type, { ...key, expect: { rev: 0 }, group_activity: fit }, options))
    .toMatchObject({ kind: 'created' })
  expect(await createOperation(db, scope, type, { ...key, expect: { rev: 0 }, group_activity: fit + 'x' }, options))
    .toMatchObject({ kind: 'payload_too_large' })
}))

test('同列待送串接，關閉資料庫重開仍有預估，確認後拒收回退並保留原範圍草稿', () => withDatabase(async (db, factory) => {
  await load(db, scope, [student, currentTerm])
  await load(db, other, [student, currentTerm, assessment({ group_activity: '測試乙班' })])
  await saveClassState(db, scope, { readSyncedSeq: 0 })
  const current = async () => (await model(db)).students[0].assessment
  expect(await current()).toMatchObject({ confirmed: emptyFields, projected: emptyFields, expect: { rev: 0 } })
  const save = fields => queueComment(db, scope, type, { ...key, ...fields }, () => true)
  const first = await save({ expect: { rev: 0 }, ...expectedFields })
  const preset = Object.fromEntries(expectedRatingKeys.map(field => [field, '大部分符合']))
  const second = await save({ expect: { after_op: first.op_id }, ...preset })
  expect(second).toMatchObject({ expect: { after_op: first.op_id }, payload: { ...key, ...preset } })
  expect((await listOperations(db, scope)).length).toBe(2)
  const reloaded = await openQueueDatabase({ factory })
  try {
    expect((await model(reloaded)).students[0].assessment).toMatchObject({
      confirmed: emptyFields, projected: { ...expectedFields, ...preset }, expect: { after_op: second.op_id },
    })
  } finally {
    reloaded.close()
  }
  expect((await model(db, other)).students[0].assessment.confirmed.group_activity).toBe('測試乙班')
  await settle(db, first, { status: 'committed', class_seq: 1,
    changes: [{ ...assessment(expectedFields), prev_rev: 0, last_op_id: first.op_id }] })
  expect(await current()).toMatchObject({ confirmed: expectedFields, projected: { ...expectedFields, ...preset } })
  await settle(db, second, { status: 'rejected', code: 'STALE_STATE' })
  expect(await current()).toMatchObject({ confirmed: expectedFields, projected: expectedFields, expect: { rev: 1 } })
  const data = await readCommentData(db, scope)
  expect(data.assessmentAttention).toMatchObject([{ operation: { op_id: second.op_id, payload: preset } }])
  expect(data.attention).toEqual([])
  expect((await readCommentData(db, other)).assessmentAttention).toEqual([])
  const issues = await readDeliveryIssues(db, scope)
  expect(issues).toMatchObject([{ operation: '評語' }])
  expect(JSON.stringify(issues)).not.toContain('大部分符合')
}))

test('舊評語與只有評量的確認學期都可讀，稀疏列補齊，未知與破損列禁止建立', () => withDatabase(async db => {
  const old = { ...key, semester: '114-1' }
  const history = { ...key, semester: '113-2' }
  await load(db, scope, [student, currentTerm,
    { entity: 'comment', key: old, rev: 1, value: { observation: '測試舊觀察' } },
    assessment({ school_service: '測試舊紀錄' }, 1, history),
    assessment({ respect_1: '錯誤值' }),
  ])
  expect((await model(db)).semesters).toEqual(['115-1', '114-1', '113-2'])
  expect((await model(db, scope, old.semester)).students[0]).toMatchObject({
    confirmed: { observation: '測試舊觀察' }, assessment: { confirmed: emptyFields, expect: null },
  })
  expect((await model(db, scope, history.semester)).students[0].assessment).toMatchObject({
    confirmed: { ...emptyFields, school_service: '測試舊紀錄' }, expect: { rev: 1 },
  })
  expect((await model(db)).students[0].assessment).toMatchObject({ confirmed: emptyFields, expect: null })
  const save = (target, version, active = () => true) => queueComment(db, scope, type,
    { ...target, expect: version, group_activity: '測試不得寫入' }, active)
  expect(await save(key, { rev: 1 })).toBeNull()
  expect(await save(old, { rev: 0 })).toBeNull()
  await saveClassState(db, scope, { readSyncedSeq: 0 })
  expect(await save(old, { rev: 0 }, () => false)).toBeNull()
  let guardChecks = 0
  expect(await save(old, { rev: 0 }, () => ++guardChecks < 3)).toBeNull()
  expect(await listOperations(db, scope)).toEqual([])
  const accepted = await save(old, { rev: 0 })
  expect(accepted).toMatchObject({ payload: { ...old } })
  expect(await save(old, { rev: 0 })).toBeNull()
  expect((await listOperations(db, scope)).map(op => op.op_id)).toEqual([accepted.op_id])
  await saveLocalLogin(db, { accountId: '測試另一帳號' })
  expect(await readCommentData(db, scope)).toBeNull()
  expect(await save(history, { rev: 1 })).toBeNull()
}))
