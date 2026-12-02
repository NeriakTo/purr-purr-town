import { expect, it, vi } from 'vitest'
import { HISTORY_STORE, observeCheckinSettlement, readCheckinHistory, saveCheckinHistory, setCheckinHistoryVisibility } from '../checkin-result/result-storage.js'
import { applyReadRowsInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { splitSubmitBatches } from '../net/batches.js'
import { setupQueue, scope } from '../ops/ledger-test-support.js'
import { buildPlaza } from '../plaza/plaza-model.js'
import { storeCursorRead } from '../read/read-storage.js'
import { withTaskAssignments } from '../read/task-assignments.js'
import { CLASS_DATA_STORES, removeOperationInTransaction, requestResult, runStorageTransaction, serializeEntityKey, saveClassState, saveDeviceSetting, saveLocalLogin } from '../storage/queue-storage.js'
import { checkinModel, planCheckin, reconcileDraft } from './checkin-model.js'
import { discardDraft, openDraft, readCheckin, submitCheckin, updateDraft } from './checkin-storage.js'

const queue = setupQueue()
const taskId = '測試作業'
const date = '2026-11-28'
const studentId = number => `測試村民${number}`
const task = {
  entity: 'task', key: { task_id: taskId }, rev: 1, value: { title: taskId, due_on: date, voided: false },
}
const student = (number, group = null) => ({
  entity: 'student', key: { student_id: studentId(number) }, rev: 1,
  value: { name: studentId(number), seat_number: number, enrollment_status: 'enrolled', group_key: group },
})
const submission = (number, status = 'pending', assignment = true, rev = 1) => ({
  entity: 'submission', key: { task_id: taskId, student_id: studentId(number) }, rev,
  value: { status, assignment_active: assignment },
})
const confirmation = (number, proposedStatus = 'missing') => ({
  entity: 'confirmation', key: { confirmation_id: `測試提議${number}` }, rev: 1,
  value: { student_id: studentId(number), task_id: taskId, kind: 'leader_proposal', status: 'pending', proposed_status: proposedStatus },
})

async function seed(count, currentScope = scope) {
  const rows = [task, ...Array.from({ length: count }, (_, index) => [student(index + 1), submission(index + 1)]).flat()]
  await runStorageTransaction(queue.db, RECEIPT_APPLY_STORES, 'readwrite', tx => applyReadRowsInTransaction(tx, currentScope, rows))
}

const fresh = () => openDraft(queue.db, scope, taskId, date)
const drafts = async () => (await readCheckin(queue.db, scope)).drafts
const modelNow = async () => checkinModel((await readCheckin(queue.db, scope)).rows, taskId, date)
const update = (draft, changes) => updateDraft(queue.db, scope, taskId, draft.generation, { ...draft, ...changes })
const submit = (model, draft, plan = planCheckin(model, draft), operationOptions = queue.options) =>
  submitCheckin(queue.db, scope, model, draft.generation, plan, { operationOptions })

it.each([
  { label: '部分指派', complete: true, counted: 3, percent: 33 },
  { label: '讀取未齊', complete: false, counted: 2, percent: 50 },
])('小隊達成率與廣場一致（$label）', async ({ complete, counted, percent }) => {
  const members = Array.from({ length: 6 }, (_, index) => student(index + 1, 'A'))
  const rows = [task, ...members, submission(1, 'on_time'), submission(2)]
  if (complete) rows.push(submission(3))
  const operations = complete ? [{
    op_id: '測試發布', class_seq: 3, type: 'task.create',
    payload: { task_id: taskId, assignee_ids: [1, 2, 3].map(studentId) },
  }] : []
  const state = { seenSeq: 3, readSyncedSeq: complete ? 3 : 2 }
  await queue.seed(...rows)
  await storeCursorRead(queue.db, scope, { stream: 'operations', items: operations, class_seq: state.seenSeq })
  await saveClassState(queue.db, scope, state)

  const [plazaSquad] = buildPlaza({ rows: withTaskAssignments(rows, rows, [], operations, state), date }).squads
  const expected = { done: 1, counted, percent }
  expect(plazaSquad).toMatchObject(expected)
  const { model } = await readCheckin(queue.db, scope, { taskId, date })
  expect(model.groups.get('A')).toMatchObject(expected)
  expect((await fresh()).model.groups.get('A')).toMatchObject(expected)
})

it('五種資料分開，只有確定有效、未被更動也沒有排隊的待收會自動準時', async () => {
  await seed(4)
  await queue.seed(student(5))
  await queue.seed(submission(2, 'pending', false, 2))
  await queue.seed(submission(3, 'leave', true, 2))
  await queue.create('submission.set_status', { task_id: taskId, student_id: studentId(4), status: 'late' })
  const { model, draft } = await fresh()
  expect(model.people.map(person => [person.status, person.queued])).toEqual([
    ['pending', false], ['unavailable', false], ['leave', false], ['late', true], ['unavailable', false],
  ])
  const plan = planCheckin(model, draft)
  expect(plan.automatic).toBe(1)
  expect(plan.items.map(({ input }) => input)).toEqual([
    { task_id: taskId, student_id: studentId(1), status: 'on_time', only_if_no_proposal: true },
  ])
  await queue.create('submission.set_status', { task_id: taskId, student_id: studentId(4), status: 'pending' })
  const afterWithdrawal = await modelNow()
  expect(afterWithdrawal.people[3]).toMatchObject({ status: 'pending', queued: true })
  const reconciled = reconcileDraft(draft, afterWithdrawal)
  expect(reconciled.changes.has(studentId(4))).toBe(true)
  expect(planCheckin(afterWithdrawal, reconciled).automatic).toBe(1)
})

it('關閉小隊及待分配時保留已標者、漏標者零筆，並只採班級規則版本做金額估算', async () => {
  await seed(4)
  await queue.seed({ ...student(1, 'D'), rev: 2 })
  await queue.seed({ ...student(2, 'D'), rev: 2 })
  await queue.seed(confirmation(4))
  await queue.seed({
    entity: 'rule', key: { rule_id: '測試扣分' }, rev: 7,
    value: { kind: 'event', event: 'submission.missing', disabled: false, amount: -17 },
  })
  const { draft, model } = await fresh()
  const edited = await update(draft, {
    marks: new Map([[studentId(1), 'missing'], [studentId(4), 'leave']]),
    excludedGroups: new Set(['D', null]),
  })
  expect(model.penalty).toEqual({ amount: 17, version: ['測試扣分', 7] })
  expect((await fresh()).draft).toEqual(edited)
  const plan = planCheckin(model, edited)
  expect(plan.retained).toEqual(new Map([['D', 1], [null, 1]]))
  expect(plan.items.map(({ input }) => input)).toEqual([
    { task_id: taskId, student_id: studentId(1), status: 'missing' },
    { task_id: taskId, student_id: studentId(4), status: 'leave' },
  ])
  expect(await queue.list()).toEqual([])
})

it('重開含舊提議版本的草稿只略過受影響列，保留其他標記且不自動送出', async () => {
  await seed(3)
  const { draft } = await fresh()
  const first = studentId(1)
  const affected = studentId(2)
  const prior = draft.versions.get(affected)
  const [submissionVersion, status, , , enrollment, group] = JSON.parse(prior.version)
  const versions = new Map(draft.versions).set(affected, {
    ...prior, proposal: 'late',
    version: JSON.stringify([submissionVersion, status, 'late', ['換版前原提議', 1], enrollment, group]),
  })
  await update(draft, { versions, marks: new Map([[first, 'missing'], [affected, 'leave']]) })

  const reopened = await fresh()
  expect(reopened.draft.marks).toEqual(new Map([[first, 'missing']]))
  expect(reopened.draft.changes.get(affected)).toMatchObject({ removedMark: true, before: { proposal: 'late' } })
  expect((await fresh()).draft).toEqual(reopened.draft)
  expect(await queue.list()).toEqual([])

  expect((await submit(reopened.model, reopened.draft)).kind).toBe('created')
  expect((await queue.list()).map(op => [op.payload.student_id, op.payload.status])).toEqual([
    [first, 'missing'], [studentId(3), 'on_time'],
  ])
  expect((await readCheckinHistory(queue.db, scope)).round.skipped).toEqual([
    { studentId: affected, name: affected, seat: 2, reason: '點收時已被別處修改' },
  ])
})

it.each([1, 25, 51])('%i 筆同筆交易，交棒按佇列序且拆包沿用實際歸組編號', async count => {
  await seed(count)
  const { draft, model } = await fresh()
  const marked = count === 25 ? new Map(model.people.slice(0, 5).map(person => [person.id, 'missing'])) : new Map()
  const edited = await update(draft, { marks: marked })
  const result = await submit(model, edited)
  const operations = await queue.list()
  expect(result).toEqual({
    kind: 'created',
    handoff: {
      scope, taskId, batchId: count === 1 ? null : operations[0].op_id,
      operationIds: operations.map(operation => operation.op_id), studentIds: model.people.map(person => person.id),
    },
  })
  expect(operations.filter(operation => operation.payload.status === 'on_time')).toHaveLength(count === 25 ? 20 : count)
  expect(operations.every(operation => operation.type === 'submission.set_status' &&
    (operation.payload.status === 'on_time' ? operation.payload.only_if_no_proposal === true : !Object.hasOwn(operation.payload, 'only_if_no_proposal')))).toBe(true)
  const requests = splitSubmitBatches({ classId: scope.classId, operations }).bodies.map(JSON.parse)
  expect(requests.map(body => body.ops.length)).toEqual(count > 50 ? [50, 1] : [count])
  expect((await drafts()).size).toBe(0)
})

it('本輪紀錄由班級資料清單涵蓋', () => {
  expect(CLASS_DATA_STORES).toContain('checkInHistory')
})

it('點收與本輪紀錄同時成立，黏性顯示及下一輪覆寫依班級隔離', async () => {
  await seed(2)
  const { model, draft } = await fresh()
  const edited = await update(draft, { marks: new Map([[studentId(1), 'missing']]) })
  const outcome = await submit(model, edited)
  const { round } = await readCheckinHistory(queue.db, scope)
  expect(outcome.kind).toBe('created')
  expect(round).toMatchObject({
    ...scope, taskId, date, batchId: outcome.handoff.batchId, title: taskId, hidden: true,
    rows: [
      { opId: outcome.handoff.operationIds[0], studentId: studentId(1), mark: 'missing', seat: 1, estimatedDeduction: null },
      { opId: outcome.handoff.operationIds[1], studentId: studentId(2), mark: 'on_time', seat: 2, automatic: true },
    ],
  })
  expect((await drafts()).size).toBe(0)
  expect(await setCheckinHistoryVisibility(queue.db, scope, round.roundId, false)).toBe(true)
  expect(await setCheckinHistoryVisibility(queue.db, scope, round.roundId, true)).toBe(true)
  expect((await readCheckinHistory(queue.db, scope)).round.hidden).toBe(true)
  expect(await setCheckinHistoryVisibility(queue.db, scope, round.roundId, false)).toBe(true)
  await openDraft(queue.db, scope, taskId, '2026-11-29')
  expect((await readCheckinHistory(queue.db, scope)).round.hidden).toBe(false)
  await queue.seed(student(3), submission(3))
  const next = await fresh()
  expect((await readCheckinHistory(queue.db, scope)).round.hidden).toBe(true)
  const second = await submit(next.model, next.draft)
  const last = (await readCheckinHistory(queue.db, scope)).round
  expect(last).toMatchObject({
    roundId: second.handoff.operationIds[0], batchId: null, hidden: true,
    rows: [{ studentId: studentId(3) }],
  })
  expect(last.rows).toHaveLength(1)
  expect(await setCheckinHistoryVisibility(queue.db, scope, round.roundId, true)).toBe(false)
  expect(await readCheckinHistory(queue.db, { ...scope, classId: '別班' })).toBeNull()
  expect(await setCheckinHistoryVisibility(queue.db, scope, last.roundId, false)).toBe(true)
  await saveLocalLogin(queue.db, { accountId: '其他測試帳號' })
  expect(await readCheckinHistory(queue.db, scope)).toBeNull()
  await expect(setCheckinHistoryVisibility(queue.db, scope, last.roundId, true))
    .rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' })
})

const historyTask = index => `測試作業${index}`
const historyRecord = (index, createdAt = index, extra = {}) => ({
  ...scope, roundId: `測試操作${index}`, taskId: historyTask(index), createdAt, date, hidden: true,
  title: historyTask(index), rows: [], ...extra,
})
const rawHistory = value => runStorageTransaction(queue.db, [HISTORY_STORE], value ? 'readwrite' : 'readonly', tx => {
  const store = tx.objectStore(HISTORY_STORE)
  return requestResult(value ? store.put(value) : store.get([scope.accountId, scope.classId]))
})
const saveRound = (index, createdAt = index, hidden = false) => runStorageTransaction(queue.db, [HISTORY_STORE], 'readwrite', tx =>
  saveCheckinHistory(tx, scope, {
    taskId: historyTask(index), title: historyTask(index), date,
    people: [{ id: '測試01', name: '測試01', seat: 1, status: 'pending' }],
  }, [{ op_id: `測試操作${createdAt}`, createdAt, payload: { student_id: '測試01', status: 'missing' } }], { hidden }))
const readRound = index => readCheckinHistory(queue.db, scope, { taskId: historyTask(index) })

it('讀舊單輪不寫入，首次寫入轉成兩輪並存並保留舊明細', async () => {
  const previous = historyRecord(1, 1, { rows: [{ opId: '測試操作1', name: '測試01', mark: 'missing' }] })
  await rawHistory(previous)
  expect((await readRound(1)).round).toEqual(previous)
  expect(await rawHistory()).toEqual(previous)
  await saveRound(2)
  expect((await readRound(1)).round).toEqual(previous)
  expect((await readRound(2)).round.roundId).toBe('測試操作2')
  expect(await rawHistory()).not.toEqual(previous)
})

it('收起與覆寫只變更指定作業，舊輪代號不能收起新輪', async () => {
  await saveRound(1)
  await saveRound(2)
  const one = (await readRound(1)).round
  const two = (await readRound(2)).round
  expect(await setCheckinHistoryVisibility(queue.db, scope, one.roundId, false)).toBe(true)
  expect((await readRound(2)).round.hidden).toBe(true)
  expect(await setCheckinHistoryVisibility(queue.db, scope, one.roundId, true)).toBe(true)
  expect((await readRound(1)).round.hidden).toBe(true)
  expect((await readRound(2)).round.rows).toEqual(two.rows)
  await saveRound(1, 3)
  expect((await readRound(1)).round.roundId).toBe('測試操作3')
  expect((await readRound(2)).round.rows).toEqual(two.rows)
  expect(await setCheckinHistoryVisibility(queue.db, scope, one.roundId, true)).toBe(false)
})

it('超過三十份依建立時間淘汰，保護當輪與前輪的放棄意圖', async () => {
  await rawHistory(historyRecord(1, 1, { rows: [{ opId: '測試操作1', abandonRequested: true }] }))
  await saveRound(1, 3)
  // 先存較晚建立的輪，確認淘汰依時間而非寫入順序。
  await saveRound(2, 5)
  await saveRound(3, 4)
  for (let index = 4; index <= 31; index++) await saveRound(index, index + 5)
  expect((await readRound(1)).round.outstanding).toMatchObject([{ opId: '測試操作1' }])
  expect((await readRound(2)).round.roundId).toBe('測試操作5')
  expect(await readRound(3)).toBeNull()
  expect((await readRound(31)).round.roundId).toBe('測試操作36')
})

it('超限且每輪都有在途放棄時全數保留，收到結案證據才淘汰', async () => {
  const rounds = Array.from({ length: 31 }, (_, index) => historyRecord(index + 1, index + 1, {
    rows: [{ opId: `測試操作${index + 1}`, abandonRequested: true }],
  }))
  const [first, ...otherRounds] = rounds
  await rawHistory({ ...first, otherRounds })
  expect(await setCheckinHistoryVisibility(queue.db, scope, first.roundId, false)).toBe(true)
  expect(await rawHistory()).toEqual({ ...first, hidden: false, otherRounds })
  await runStorageTransaction(queue.db, [HISTORY_STORE], 'readwrite', tx =>
    observeCheckinSettlement(tx, { ...scope, op_id: first.roundId, kind: 'cancelled' }))
  expect((await readRound(1)).round.hidden).toBe(false)
  expect(await setCheckinHistoryVisibility(queue.db, scope, first.roundId, true)).toBe(true)
  expect(await readRound(1)).toBeNull()
  expect((await readRound(31)).round).toEqual(rounds[30])
})

it('前 30 輪的放棄意圖都在途時，第 31 輪與前 30 輪一併保留', async () => {
  const [first, ...otherRounds] = Array.from({ length: 30 }, (_, index) => historyRecord(index + 1, index + 1, {
    rows: [{ opId: `測試操作${index + 1}`, abandonRequested: true }],
  }))
  await rawHistory({ ...first, otherRounds })
  await saveRound(31, 31, true)
  expect((await readRound(31)).round).toMatchObject({ roundId: '測試操作31', hidden: true })
  expect((await rawHistory()).otherRounds).toEqual([first, ...otherRounds])
})

it('寫入新輪時，原本展開的最舊輪會收起並保留', async () => {
  const first = historyRecord(1, 1, { hidden: false })
  const otherRounds = Array.from({ length: 29 }, (_, index) => historyRecord(index + 2))
  await rawHistory({ ...first, otherRounds })
  await saveRound(31, 31, true)
  expect((await readRound(1))?.round).toEqual({ ...first, hidden: true })
  expect(await readRound(2)).toBeNull()
  expect((await readRound(31))?.round.roundId).toBe('測試操作31')
})

it('本輪寫入後交易中止時回滾 OP-14、草稿刪除與紀錄覆寫，空送出不建紀錄', async () => {
  await seed(1)
  const first = await fresh()
  const empty = { ...first.draft, excludedGroups: new Set([null]) }
  expect(await submit(first.model, empty)).toEqual({ kind: 'empty' })
  expect(await readCheckinHistory(queue.db, scope)).toBeNull()
  expect((await submit(first.model, first.draft)).kind).toBe('created')
  await queue.seed(student(2), submission(2))
  const { model, draft } = await fresh()
  const previous = await readCheckinHistory(queue.db, scope)
  const queued = await queue.list()

  const realPut = IDBObjectStore.prototype.put
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (...args) {
    const request = realPut.apply(this, args)
    if (this.name === 'checkInHistory') request.addEventListener('success', () => this.transaction.abort(), { once: true })
    return request
  })
  try {
    expect(await submit(model, draft)).toMatchObject({ kind: 'storage_error' })
  } finally {
    put.mockRestore()
  }
  expect(await queue.list()).toEqual(queued)
  expect((await drafts()).get(taskId)).toEqual(draft)
  expect(await readCheckinHistory(queue.db, scope)).toEqual(previous)
})

it.each(['version', 'student', 'assignment', 'void', 'rule'])('送出途中遇到 %s 更新就同筆取消並保留原草稿', async kind => {
  await seed(2)
  const { draft, model } = await fresh()
  const edited = await update(draft, { marks: new Map([[studentId(1), 'missing']]) })
  const change = {
    version: submission(2, 'leave', true, 2),
    student: submission(2, 'on_time', true, 2),
    assignment: submission(2, 'pending', false, 2),
    void: { ...task, rev: 2, value: { ...task.value, voided: true } },
    rule: { entity: 'rule', key: { rule_id: '測試扣分' }, rev: 7,
      value: { kind: 'event', event: 'submission.missing', disabled: false, amount: -17 } },
  }[kind]
  const updateFromElsewhere = queue.seed(change)
  const result = await submit(model, edited)
  await updateFromElsewhere
  expect(result).toMatchObject({ kind: 'storage_error', code: 'CHECKIN_DATA_CHANGED' })
  expect(await queue.list()).toEqual([])
  expect((await drafts()).get(taskId)).toEqual(edited)
})

it('兩分頁同世代只能送一份，清稿後舊分頁無法留下標記或再送', async () => {
  await seed(2)
  const first = await fresh()
  const second = await fresh()
  expect(second.draft.generation).toBe(first.draft.generation)
  const outcomes = await Promise.all([submit(first.model, first.draft), submit(second.model, second.draft)])
  expect(outcomes.map(result => result.code ?? result.kind).sort()).toEqual(['CHECKIN_DRAFT_CHANGED', 'created'])
  await expect(update(second.draft, { choice: 'late' })).rejects.toMatchObject({ code: 'CHECKIN_DRAFT_CHANGED' })
  expect(await queue.list()).toHaveLength(2)
  expect((await drafts()).size).toBe(0)
})

it('同一列的舊待送變更用 after_op，其餘讀 confirmed rev，第三筆存不成時不留半包也不刪稿', async () => {
  await seed(3)
  const old = await queue.create('submission.set_status', { task_id: taskId, student_id: studentId(1), status: 'pending' })
  const { model, draft: open } = await fresh()
  const draft = await update(open, { marks: new Map([[studentId(1), 'missing']]) })
  const plan = planCheckin(model, draft)
  expect(plan.items.map(item => item.expect)).toEqual([{ after_op: old.operation.op_id }, { rev: 1 }, { rev: 1 }])
  const id = queue.options.randomUUID()
  const failure = await submit(model, draft, plan, { ...queue.options, randomUUID: () => id })
  expect(failure.kind).toBe('storage_error')
  expect(await queue.list()).toEqual([old.operation])
  expect((await drafts()).get(taskId)).toEqual(draft)
  expect((await submit(model, draft)).kind).toBe('created')
  expect((await queue.list()).slice(1).map(operation => operation.expect)).toEqual(plan.items.map(item => item.expect))
})

it('沒有合格的人、切班切日或未建成，無法造成一筆寫入，作廢只能捨棄', async () => {
  await seed(1)
  const { draft, model } = await fresh()
  const otherClass = { ...scope, classId: '另一測試班' }
  await seed(1, otherClass)
  expect((await readCheckin(queue.db, otherClass)).drafts.size).toBe(0)
  expect((await openDraft(queue.db, scope, taskId, '2026-11-29')).model.availability).toBe('unavailable')
  const excluded = await update(draft, { excludedGroups: new Set([null]) })
  expect(await submit(model, excluded)).toEqual({ kind: 'empty' })
  await saveClassState(queue.db, scope, { notCreated: true })
  expect(await submit(model, excluded, planCheckin(model, draft))).toMatchObject({ kind: 'storage_error', code: 'CLASS_NOT_CREATED' })
  await queue.seed({ ...task, rev: 2, value: { ...task.value, voided: true } })
  expect((await fresh()).model.availability).toBe('voided')
  await discardDraft(queue.db, scope, taskId, excluded.generation)
  expect(await queue.list()).toEqual([])
  expect((await drafts()).size).toBe(0)
})

it('二十人三種例外，預估二十五分而缺規則時不猜測', async () => {
  await seed(20)
  const input = { task_id: taskId, student_id: studentId(5) }
  await queue.create('submission.set_status', { ...input, status: 'late' })
  await queue.create('submission.set_status', { ...input, status: 'pending' })
  const pendingId = (await queue.list()).at(-1).op_id
  const { draft } = await fresh()
  const edited = await update(draft, { marks: new Map([[studentId(5), 'missing'], [studentId(8), 'late'], [studentId(13), 'leave']]) })
  expect(planCheckin(await modelNow(), edited).estimatedDeduction).toBeNull()
  for (const [event, amount] of [['submission.missing', -20], ['submission.late', -5]]) {
    await queue.seed({ entity: 'rule', key: { rule_id: event }, rev: 1, value: { kind: 'event', event, amount, disabled: false } })
  }
  const model = await modelNow()
  const plan = planCheckin(model, edited)
  expect(plan.estimatedDeduction).toBe(25)
  expect(plan.automatic).toBe(17)
  expect(plan.items[4].expect).toEqual({ after_op: pendingId })
  expect(plan.items[7].expect).toEqual({ rev: 1 })
  expect(plan.items.map(item => item.input.status)).toEqual(Array.from({ length: 20 }, (_, index) =>
    ({ 4: 'missing', 7: 'late', 12: 'leave' })[index] ?? 'on_time'))
  expect(await submit(model, edited, plan)).toMatchObject({ kind: 'created' })
  const batch = (await queue.list()).slice(-20)
  const requests = splitSubmitBatches({ classId: scope.classId, operations: batch }).bodies.map(JSON.parse)
  expect(requests.flatMap(body => body.ops).map(op => op.payload.only_if_no_proposal)).toEqual(
    plan.items.map(item => item.input.status === 'on_time' ? true : undefined))
})

it('只送可安全點收的人，另一端與學生直記造成的略過都留在本輪歷程', async () => {
  await seed(3)
  const { draft } = await fresh()
  await queue.seed(submission(2, 'late', true, 2), submission(3, 'on_time', true, 2))
  const model = await modelNow()
  const edited = await update(draft, reconcileDraft(draft, model))
  const result = await submit(model, edited)
  expect(result.handoff.studentIds).toEqual([studentId(1)])
  const { round } = await readCheckinHistory(queue.db, scope)
  expect(round.skipped).toEqual([
    expect.objectContaining({ studentId: studentId(2), reason: '點收時已被別處修改' }),
    expect.objectContaining({ studentId: studentId(3), reason: '點收時已被別處修改' }),
  ])
})

it('全數不可送時保留草稿與略過原因，零操作', async () => {
  await seed(1)
  await fresh()
  await queue.seed(submission(1, 'on_time', true, 2))
  const { model, draft } = await fresh()
  expect(planCheckin(model, draft).skipped).toEqual([
    expect.objectContaining({ studentId: studentId(1), reason: '點收時已被別處修改' }),
  ])
  expect(await submit(model, draft)).toEqual({ kind: 'empty' })
  expect(await queue.list()).toEqual([])
  expect((await drafts()).get(taskId)).toEqual(draft)
  expect(await readCheckinHistory(queue.db, scope)).toBeNull()
})

it('本機索引版次與投影不同時略過該生，其他同學照常送出', async () => {
  await seed(2)
  const { draft } = await fresh()
  const key = submission(2).key
  await runStorageTransaction(queue.db, ['queuedTargets'], 'readwrite', tx =>
    requestResult(tx.objectStore('queuedTargets').put({
      ...scope, entity: 'submission', entityKey: serializeEntityKey(key),
      client_seq: 1, op_id: queue.options.randomUUID(),
    })))
  const { model, localVersions } = await readCheckin(queue.db, scope, { taskId, date })
  const plan = planCheckin(model, draft, localVersions)
  expect(await submit(model, draft, plan)).toMatchObject({
    kind: 'created', handoff: { studentIds: [studentId(1)] },
  })
  expect((await queue.list()).map(operation => operation.expect)).toEqual([{ rev: 1 }])
  const { round } = await readCheckinHistory(queue.db, scope)
  expect(round.skipped).toEqual([
    expect.objectContaining({ studentId: studentId(2), reason: '無法核對繳交狀態版次' }),
  ])
})


it('同一筆交易留下原輪、清掉草稿，原筆一律保存相同的完整上傳快照', async () => {
  await seed(3)
  await fresh()
  await queue.seed(submission(3, 'on_time', true, 2))
  const { model, draft } = await fresh()
  const edited = await update(draft, { marks: new Map([[studentId(1), 'missing']]) })
  const result = await submit(model, edited)
  const operations = await queue.list()
  const [first, second] = result.handoff.operationIds
  const snapshot = {
    v: 1, round_id: first, task_id: taskId, title: taskId, view_date: date,
    device_created_at: '1970-01-01T00:00:00.000Z',
    originals: [
      { op_id: first, student_id: studentId(1), seat: 1, name: studentId(1),
        mark: 'missing', automatic: false, before: 'pending', estimated_deduction: null },
      { op_id: second, student_id: studentId(2), seat: 2, name: studentId(2),
        mark: 'on_time', automatic: true, before: 'pending', estimated_deduction: 0 },
    ],
    skipped: [{ student_id: studentId(3), seat: 3, name: studentId(3), reason: 'CHANGED_DURING_CHECKIN' }],
  }
  expect((await drafts()).size).toBe(0)
  expect((await rawHistory()).checkinRound).toEqual(snapshot)
  expect(operations.map(operation => operation.checkinRound)).toEqual([snapshot, snapshot])
  expect(JSON.parse(splitSubmitBatches({ classId: scope.classId, operations }).bodies[0]).checkin_round).toEqual(snapshot)
})

it('快照依 Unicode 字元截斷，切點遇到代理對會保留完整字元，本機繼續顯示原文', async () => {
  await seed(2)
  const titlePrefix = '測'.repeat(4095) + '🐾'
  const namePrefix = '測'.repeat(499) + '🐾'
  const longTitle = titlePrefix + '後'
  const longName = namePrefix + '後'
  await queue.seed({ ...task, rev: 2, value: { ...task.value, title: longTitle } },
    { ...student(1), rev: 2, value: { ...student(1).value, name: longName } })
  const { model, draft } = await fresh()
  expect((await submit(model, draft)).kind).toBe('created')
  const round = await rawHistory()
  expect(round.title).toBe(longTitle)
  expect(round.rows[0].name).toBe(longName)
  expect(round.checkinRound.title).toBe(titlePrefix)
  expect(round.checkinRound.originals[0].name).toBe(namePrefix)
})

it.each([
  ['座號超限', { seat_number: 2147483648 }],
  ['空字元', { name: '測試\u0000' }],
  ['單獨代理碼元', { name: '測試\ud800' }],
])('%s 讓整輪在建立時決定不帶快照，原筆與原輪照存', async (_reason, invalid) => {
  await seed(2)
  const person = student(2)
  await queue.seed({ ...person, rev: 2, value: { ...person.value, ...invalid } })
  const { model, draft } = await fresh()
  expect((await submit(model, draft)).kind).toBe('created')
  const operations = await queue.list()
  expect((await drafts()).size).toBe(0)
  expect((await rawHistory()).checkinRound).toBeNull()
  expect(operations.map(operation => operation.checkinRound)).toEqual([null, null])
  const { bodies } = splitSubmitBatches({ classId: scope.classId, operations, relayPass: '測試新通行碼' })
  expect(JSON.parse(bodies[0])).not.toHaveProperty('checkin_round')
})

it('首筆取消及本機原輪淘汰後，尚未送的原筆仍保留原快照', async () => {
  await seed(2)
  const { model, draft } = await fresh()
  expect((await submit(model, draft)).kind).toBe('created')
  const { checkinRound, roundId } = await rawHistory()
  expect(checkinRound).toMatchObject({ round_id: roundId })
  await runStorageTransaction(queue.db, ['localLogin', 'queuedOps', 'queuedTargets', HISTORY_STORE], 'readwrite', async tx => {
    await removeOperationInTransaction(tx, scope, roundId)
    await observeCheckinSettlement(tx, { ...scope, op_id: roundId, kind: 'cancelled' })
  })
  for (let index = 1; index <= 30; index++) await saveRound(index, index, true)
  expect(await readCheckinHistory(queue.db, scope, { taskId })).toBeNull()
  const operations = await queue.list()
  expect(operations).toHaveLength(1)
  const [body] = splitSubmitBatches({ classId: scope.classId, operations }).bodies.map(JSON.parse)
  expect(body.checkin_round).toEqual(checkinRound)
  expect(body.ops.map(op => op.op_id)).toEqual([checkinRound.originals[1].op_id])
})


it.each([[false, 450_000], [true, 470_000]])('單筆 GAS 預檢在保留餘裕後判定退路 %s', async (omitted, passLength) => {
  await seed(1)
  await saveDeviceSetting(queue.db, 'relay_pass', 'a'.repeat(passLength))
  const { model, draft } = await fresh()
  expect((await submit(model, draft)).kind).toBe('created')
  const operations = await queue.list()
  const { checkinRound } = await rawHistory()
  expect(checkinRound).toEqual(omitted ? null : expect.objectContaining({ round_id: operations[0].op_id }))
  expect(operations[0].checkinRound).toEqual(checkinRound)
  const { bodies, blocked } = splitSubmitBatches({ classId: scope.classId, operations, relayPass: '測試新通行碼' })
  expect(blocked).toBeNull()
  expect(JSON.parse(bodies[0]).checkin_round).toEqual(omitted ? undefined : checkinRound)
})
