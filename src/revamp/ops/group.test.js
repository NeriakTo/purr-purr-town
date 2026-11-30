import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { applyReadRowsInTransaction, applyReceiptInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { projectRows, readProjectedRows } from '../data/predicted-data.js'
import { listOperations, openQueueDatabase, removeOperationInTransaction, resolveExpect, runStorageTransaction, saveClassState, saveLocalLogin } from '../storage/queue-storage.js'
import { createOperationBatch, describeTargets, projectors } from './index.js'

const scope = { accountId: '測試帳號', classId: '測試班級' }
const student = student_id => ({ entity: 'student', key: { student_id } })
const group = { entity: 'group', key: { group_key: 'A' } }
const rows = [
  { ...student('測試01'), rev: 3, value: { name: '測試01', enrollment_status: 'enrolled', group_key: 'A' } },
  { ...student('測試02'), rev: 4, value: { name: '測試02', enrollment_status: 'enrolled', group_key: null } },
]
const assign = { type: 'group.assign_students', input: { items: [
  { student_id: '測試01', group_key: 'unassigned', expect: { rev: 3 } },
  { student_id: '測試02', group_key: 'A', expect: { rev: 4 } },
] } }
const save = { type: 'group.save', input: { group_key: 'A', name: '測試小隊', leader_student_id: null, expect: { rev: 0 } } }
let db

const seed = (...changes) => runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
  applyReadRowsInTransaction(tx, scope, changes))
const enqueue = (items = [assign, save]) => createOperationBatch(db, scope, items, {
  randomUUID: () => crypto.randomUUID(), now: () => 0,
})

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, { accountId: scope.accountId })
  await seed(...rows)
})
afterEach(() => db.close())

it('OP-08 逐項版本、OP-09 頂層版本，混合儲存按順序同批入列', async () => {
  expect(await enqueue()).toMatchObject({ kind: 'created' })
  const [assignment, metadata] = await listOperations(db, scope)
  expect(assignment).toMatchObject({ type: assign.type, payload: assign.input })
  expect(assignment).not.toHaveProperty('expect')
  expect(metadata).toMatchObject({
    type: save.type, expect: { rev: 0 }, payload: { group_key: 'A', name: '測試小隊', leader_student_id: null },
    batch_id: assignment.batch_id, client_seq: assignment.client_seq + 1,
  })
  expect(metadata.payload).not.toHaveProperty('expect')
  expect(assignment.batch_id).toBeTruthy()
  expect(describeTargets(assignment).targets).toEqual([student('測試01'), student('測試02')])
  expect(await resolveExpect(db, scope, student('測試02'))).toEqual({ after_op: assignment.op_id })
  expect(await resolveExpect(db, scope, group)).toEqual({ after_op: metadata.op_id })
})

it.each(['group.assign_students', 'group.save'])('只撤銷被拒的 %s 投影', async rejected => {
  expect(await enqueue()).toMatchObject({ kind: 'created' })
  const projected = await readProjectedRows(db, scope, projectors)
  expect(projected.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ ...student('測試01'), value: { ...rows[0].value, group_key: null } }),
    expect.objectContaining({ ...group, value: { name: '測試小隊', leader_student_id: null } }),
  ]))
  const stored = await listOperations(db, scope)
  const confirmed = rows.map(row => ({ ...row, entityKey: JSON.stringify(row.key) }))
  const remaining = projectRows(confirmed, stored.filter(op => op.type !== rejected), projectors).rows
  expect(remaining.find(row => row.key.student_id === '測試01').value.group_key)
    .toBe(rejected === assign.type ? 'A' : null)
  expect(remaining.find(row => row.entity === 'group')?.value.name)
    .toBe(rejected === save.type ? undefined : '測試小隊')
})

it('交易內發現其中一位村民版本已換，整批都不入列', async () => {
  await seed({ ...rows[1], rev: 5 })
  expect(await enqueue()).toMatchObject({ kind: 'stale_state', index: 0 })
  expect(await listOperations(db, scope)).toEqual([])
})

it('同一列已有待送操作時沿用老師看到的前筆條件', async () => {
  const first = await enqueue([assign])
  expect(first.kind).toBe('created')
  const previous = first.operations[0]
  const followup = { ...assign, input: { items: [
    { student_id: '測試01', group_key: 'A', expect: { after_op: previous.op_id } },
  ] } }
  expect(await enqueue([followup])).toMatchObject({ kind: 'created', operations: [{ payload: followup.input }] })
})

it.each([
  ['重複的村民', [assign.input.items[0], assign.input.items[0]]],
  ['缺少逐項版本', [{ student_id: '測試01', group_key: 'A' }]],
  ['超過 200 項', Array.from({ length: 201 }, (_, i) => ({ ...assign.input.items[0], student_id: String(i) }))],
])('OP-08 擋下%s', async (_label, items) => {
  expect(await enqueue([{ ...assign, input: { items } }])).toMatchObject({ kind: 'invalid_input', field: 'items' })
  expect(await listOperations(db, scope)).toEqual([])
})

it('班級未建成時不入列', async () => {
  await saveClassState(db, scope, { notCreated: true })
  expect(await enqueue()).toMatchObject({ kind: 'storage_error', code: 'CLASS_NOT_CREATED' })
  expect(await listOperations(db, scope)).toEqual([])
})

it('前筆已成立且確認列仍是該收據版本時使用原本的 after_op', async () => {
  const first = await enqueue([assign])
  expect(first.kind).toBe('created')
  const { op_id } = first.operations[0]
  await runStorageTransaction(db, [...RECEIPT_APPLY_STORES, 'queuedOps', 'queuedTargets'], 'readwrite', async tx => {
    await applyReceiptInTransaction(tx, scope, {
      status: 'committed', class_seq: 1,
      changes: [{ ...student('測試01'), prev_rev: 3, rev: 4, value: { group_key: null }, last_op_id: op_id }],
    })
    await removeOperationInTransaction(tx, scope, op_id)
  })
  const input = { items: [{ student_id: '測試01', group_key: 'A', expect: { after_op: op_id } }] }
  expect(await enqueue([{ ...assign, input }])).toMatchObject({ kind: 'created', operations: [{ payload: input }] })
})

it('只改組名保留組長，同一小隊列過期時不借新版本重套', async () => {
  await seed({ ...group, rev: 2, value: { name: '測試原隊名', leader_student_id: '測試01' } })
  const input = { group_key: 'A', name: '測試新隊名', expect: { rev: 2 } }
  expect(await enqueue([{ ...save, input: { ...input, expect: { rev: 1 } } }])).toMatchObject({ kind: 'stale_state' })
  expect(await listOperations(db, scope)).toEqual([])
  const result = await enqueue([{ ...save, input }])
  expect(result).toMatchObject({ kind: 'created' })
  expect(describeTargets(result.operations[0])).not.toHaveProperty('expectTarget')
  expect((await readProjectedRows(db, scope, projectors)).rows.find(row => row.entity === 'group').value)
    .toEqual({ name: '測試新隊名', leader_student_id: '測試01' })
})
