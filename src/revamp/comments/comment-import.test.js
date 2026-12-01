import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { Buffer } from 'node:buffer'
import { expect, test, vi } from 'vitest'
import { schoolWorkbook, sampleRow } from '../../../e2e/comment-import-fixture.js'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { createOperation, projectors } from '../ops/index.js'
import { projectRows } from '../data/predicted-data.js'
import { splitSubmitBatches } from '../net/batches.js'
import { listOperations, openQueueDatabase, removeOperationInTransaction, runStorageTransaction, saveClassState,
  saveLocalLogin, serializeEntityKey } from '../storage/queue-storage.js'
import { inspectSchoolFile } from './comment-import-file.js'
import { planCommentImport, importReadiness } from './comment-import-plan.js'
import { queueSchoolCommentImport, readCommentData } from './comment-data.js'
import { importOperationResult } from './comment-import-results.js'

const term = '114-2'
const scope = { accountId: '測試帳號', classId: '測試班' }
const active = () => true
const fail = '這列有無法寫入的內容'
const unreadable = '這列有無法讀取的儲存格'
const target = (seat = 1, semester = term) => ({ student_id: '測試0' + seat, semester })
const row = (entity, key, value, rev = 1) => ({ entity, key, value, rev })
const comment = (seat, value, rev) => row('comment', target(seat), value, rev)
const assessment = (seat, value, rev) => row('comment_assessment', target(seat), value, rev)
const student = (seat, value = {}) => row('student', { student_id: target(seat).student_id },
  { name: '測試0' + seat, seat_number: seat, enrollment_status: 'enrolled', ...value })
const setting = (key, value) => row('setting', { key }, { value })
const base = [row('class', { class_id: scope.classId }, { name: '測試班' }),
  student(1), student(2), student(3), setting('currentSemester', term),
  setting('schoolCommentClass', { grade: 4, classNum: 12 })]
function snapshot(confirmed = base, { queued = [], knownMissing = true, notCreated = false } = {}) {
  const stored = confirmed.map(entry => ({ ...entry, entityKey: serializeEntityKey(entry.key) }))
  return { confirmed, queued, state: { notCreated }, rows: projectRows(stored, queued, projectors).rows, knownMissing,
    classroomName: '測試班' }
}
const file = (bytes, name = '測試.XLSX') => ({ name, size: bytes.length,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })
const parse = async (rows, edit) => inspectSchoolFile(file(await schoolWorkbook(rows, edit)))
const plan = async (rows, data, checked) => planCommentImport((await parse(rows)).rows, data, scope, checked)
const item = (type, seat, expect, fields) => ({ type, input: { ...target(seat), expect, ...fields } })
const save = 'comment.save'
const assess = 'comment_assessment.save'

test('指定工作表、兩列逐字表頭及完整合併才接受；四種檔案異常各有訊息', async () => {
  const broken = Buffer.from('測試')
  await expect(inspectSchoolFile(file(broken, '測試.xls'))).resolves.toMatchObject({ error: '只接受 .xlsx 檔案' })
  await expect(inspectSchoolFile(file(broken))).resolves.toMatchObject({ error: '讀取學校檔失敗，請重新選檔' })
  await expect(inspectSchoolFile(file(Buffer.alloc(0)))).resolves.toMatchObject({ error: '檔案沒有學生資料' })
  await expect(parse([{}, {}])).resolves.toMatchObject({ error: '檔案沒有學生資料' })
  await expect(parse([sampleRow(1)])).resolves.toMatchObject({ rows: [{ line: 3 }] })
  for (const edit of [
    sheet => { sheet.name = '測試分頁' },
    sheet => { sheet.getCell('A1').value += '測試' },
    sheet => { sheet.getCell('E2').value += '測試' },
    sheet => sheet.unMergeCells('A1:A2'),
    sheet => { sheet.getCell('AP1').value = '測試'; sheet.mergeCells('AP1:AP2') },
    sheet => { sheet.unMergeCells('A1:A2'); sheet.mergeCells('A1:A3') },
  ]) {
    await expect(parse([sampleRow(1)], edit)).resolves.toMatchObject({ error: '學校檔表頭不符，請重新選檔' })
  }
})

test('隔離公式、共享公式、錯誤、日期、富文字與資料合併；有限數與布林轉文字', async () => {
  const rows = [
    sampleRow(1, { AN: { formula: '1+1', result: 2 } }), sampleRow(4, { AN: { sharedFormula: 'AN3', result: 2 } }),
    sampleRow(5, { AO: { error: '#DIV/0!' } }), sampleRow(6, { AN: new Date('2026-12-01') }),
    sampleRow(7, { AN: { richText: [{ text: '測試' }] } }), sampleRow(8), sampleRow(9), {},
    sampleRow('003', { AN: 0, AO: false }),
  ]
  const parsed = await parse(rows, sheet => sheet.mergeCells('AO8:AP9'))
  expect(parsed.rows.map(entry => [entry.line, entry.error])).toEqual([
    [3, unreadable], [4, unreadable], [5, unreadable], [6, unreadable], [7, unreadable],
    [8, unreadable], [9, unreadable], [11, undefined],
  ])
  expect(planCommentImport(parsed.rows, snapshot(), scope).items)
    .toEqual([item(save, 3, { rev: 0 }, { comment: '0', motto: 'false' })])
})

test('座號用安全正整數，整組排除重複與歧義，姓名須逐列勾選', async () => {
  const data = snapshot([...base, student(4, { seat_number: 3 })])
  const rows = [
    sampleRow(' 01 ', { AN: '測試甲' }), sampleRow(1, { AN: '測試乙' }), sampleRow(2, { D: '測試09', AN: '測試丙' }),
    sampleRow(3), sampleRow(99), { D: '測試06' }, ...[0, '1.0', -1, '2a', '9007199254740992'].map(C => ({ C })),
    { AN: '  \n' },
  ]
  const result = await plan(rows, data)
  expect(result.counts).toEqual({ writable: 0, names: 1, problems: 10 })
  expect(result.rows.map(entry => entry.error ?? null)).toEqual([
    '座號重複', '座號重複', null, '座號重複', '班上沒有這個座號', '缺少座號', ...Array(5).fill('座號格式不正確'),
  ])
  expect((await plan(rows, data, new Set([5]))).items).toEqual([item(save, 2, { rev: 0 }, { comment: '測試丙' })])
})

test('依待送投影、個別鎖與獨立版本找差異；保留多行、不清空、未知版本不寫', async () => {
  const saved = [...base, comment(1, { observation: '測試觀察', comment: '測試舊評語', motto: '測試箴言' }),
    comment(2, { motto_locked: true, comment: '測試舊評語' }), assessment(1, { group_activity: '測試舊活動' }, 4),
    { ...assessment(3, {}, 2), incomplete: true }]
  const queued = [
    { type: 'comment.set_lock', op_id: '測試鎖', status: 'queued', client_seq: 1,
      payload: { ...target(), comment_locked: true, motto_locked: false } },
    { type: assess, op_id: '測試活動', status: 'queued', client_seq: 2, payload: { ...target(), group_activity: '測試待送' } },
  ]
  const result = await plan([
    sampleRow(1, { E: '待改進', J: '測試建議', AI: '測試待送', AN: '測試新評語', AO: ' 測試\n第二行 ' }),
    sampleRow(2, { AN: '測試新評語', AO: '測試新箴言' }), sampleRow(3, { AI: '測試活動', AN: '測試評語' }),
  ], snapshot(saved, { queued, knownMissing: false }))
  expect(result.counts).toEqual({ writable: 2, names: 0, problems: 1 })
  expect(result.rows.map(entry => [entry.summary, entry.error])).toEqual([
    ['行為 1 項、具體建議 1 格、八字箴言（評語已鎖定，不動）', undefined],
    ['評語（八字箴言已鎖定，不動）', undefined], ['—', '資料版本未確認'],
  ])
  expect(result.items).toEqual([
    item(assess, 1, { after_op: '測試活動' }, { respect_1: '待改進', respect_suggestion: '測試建議' }),
    item(save, 1, { after_op: '測試鎖' }, { motto: ' 測試\n第二行 ' }),
    item(save, 2, { rev: 1 }, { comment: '測試新評語' }),
  ])
  const unchanged = await plan([sampleRow(1, { AI: '測試待送', AN: ' \n' })], snapshot(saved, { queued }))
  expect(unchanged.rows[0]).toMatchObject({ summary: '沒有要更新的內容', status: '不變' })
  expect(unchanged.items).toEqual([])
  queued[0].status = 'cancelling'
  expect((await plan([sampleRow(1, { AO: '測試新箴言' })], snapshot(saved, { queued }))).rows[0].error).toBe('資料版本未確認')
})

test('四種跳脫及字面單引號等值，無基線時保留引號，姓名採同規則', async () => {
  const data = snapshot([...base, student(1, { name: '=測試01' }), comment(1, { comment: '+測試評語', motto: "'=測試箴言" }),
    assessment(1, { group_activity: '-測試活動', school_service: '@測試服務', community_service: "'測試服務" })])
  const matching = sampleRow(1, { D: "'=測試01", AN: "'+測試評語", AO: "'=測試箴言",
    AI: "'-測試活動", AJ: "'@測試服務", AK: "'測試服務" })
  expect(await plan([matching], data)).toMatchObject({ counts: { writable: 0, names: 0, problems: 0 }, rows: [{ status: '不變' }] })
  const different = await plan([matching], snapshot(), new Set([3]))
  expect(different.counts).toEqual({ writable: 1, names: 1, problems: 0 })
  expect(different.items).toEqual([
    item(assess, 1, { rev: 0 }, { group_activity: "'-測試活動", school_service: "'@測試服務", community_service: "'測試服務" }),
    item(save, 1, { rev: 0 }, { comment: "'+測試評語", motto: "'=測試箴言" }),
  ])
})

test('非法評等、字數、Unicode 與 63 KiB 封套以列為單位阻擋', async () => {
  const parsed = await parse([
    sampleRow(1, { E: '符合', AN: '測試合法評語' }), sampleRow(2, { AN: '測'.repeat(2001) }),
    sampleRow(3, { AO: '測'.repeat(201) }), sampleRow(4, { AI: '測'.repeat(22000) }),
    sampleRow(5, { AI: '測試' }), sampleRow(6, { AI: '測試合法活動' }),
  ])
  parsed.rows[4].cells[34] = '測試\u0000'
  const result = planCommentImport(parsed.rows, snapshot([...base, student(4), student(5), student(6)]), scope)
  expect(result.rows.map(entry => entry.error)).toEqual([fail, fail, fail, fail, fail, undefined])
  expect(result.items).toEqual([item(assess, 6, { rev: 0 }, { group_activity: '測試合法活動' })])
  const big = '測'.repeat(22000)
  const alreadySaved = snapshot([...base, assessment(1, { group_activity: big })])
  expect((await plan([sampleRow(1, { AI: big, AN: '測試短評語' })], alreadySaved)).items)
    .toEqual([item(save, 1, { rev: 0 }, { comment: '測試短評語' })])
})

test('確認學期與年級班序優先，待送學期不改目標，日期後備與空班及同步狀態', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    for (const [date, expected] of [['2026-08-01T12:00:00', '115-1'], ['2027-01-15T12:00:00', '115-1'],
      ['2027-02-01T12:00:00', '115-2'], ['2027-07-31T12:00:00', '115-2']]) {
      vi.setSystemTime(new Date(date))
      const unset = snapshot([student(1), setting('currentSemester', '115-3')])
      expect(await plan([sampleRow(1, { AN: '測試評語' })], unset)).toMatchObject({ semester: expected, classMismatch: false })
    }
    const queued = [{ type: 'setting.set', op_id: '測試設定', status: 'queued', client_seq: 1,
      payload: { key: 'currentSemester', value: '115-2' } }]
    expect(await plan([sampleRow(1, { A: 5, AN: '測試評語' })], snapshot(base, { queued }))).toMatchObject({
      semester: term, classMismatch: true, items: [item(save, 1, { rev: 0 }, { comment: '測試評語' })],
    })
    expect(await plan([sampleRow(1), sampleRow(2, { A: ' ', B: '012' })], snapshot())).toMatchObject({ classMismatch: false })
    expect(importReadiness(snapshot([], { knownMissing: false }))).toBe('資料尚未同步，請連線後再試')
    expect(importReadiness(snapshot([]))).toBe('尚無學生資料')
    expect(importReadiness(snapshot(base, { notCreated: true }))).toBe('這個班沒有建成，不能再記')
    const creating = { type: 'class.create', status: 'queued', op_id: '測試建班',
      payload: { class_id: scope.classId, name: '測試班', student_ids: [] } }
    expect(importReadiness(snapshot(base, { queued: [creating] })))
      .toBe('這個班沒有建成，不能再記')
    expect(importReadiness(snapshot([student(1)], { knownMissing: false }))).toBe('資料尚未同步，請連線後再試')
    expect(importReadiness(snapshot(base, { knownMissing: false }))).toBe('')
  } finally {
    vi.useRealTimers()
  }
})

function load(db, rows, where = scope) {
  return runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite',
    tx => applyReadRowsInTransaction(tx, where, rows))
}

async function withDb(run) {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId, expiresAt: new Date(Date.now() + 60000).toISOString() })
    await load(db, base)
    await saveClassState(db, scope, { readSyncedSeq: 0 })
    await run(db)
  } finally {
    db.close()
  }
}

test('雙實體有獨立版號、同一批號及連續序號，54 筆依傳輸規則拆兩批並隔離班級', () => withDb(async db => {
  const roster = Array.from({ length: 27 }, (_, index) => student(index + 1))
  await load(db, [...roster, assessment(1, { group_activity: '測試舊值' }, 4)])
  const other = { ...scope, classId: '測試另一班' }
  await load(db, [student(1), comment(1, { comment: '測試另一班' })], other)
  const first = await createOperation(db, scope, save, item(save, 1, { rev: 0 }, { observation: '測試觀察' }).input,
    { randomUUID: () => crypto.randomUUID(), now: Date.now })
  const parsed = await parse(roster.map((_, i) => sampleRow(i + 1, { AN: '測試評語', AI: '測試活動' })))
  const reviewed = planCommentImport(parsed.rows, await readCommentData(db, scope), scope)
  const queued = await queueSchoolCommentImport(db, scope, parsed.rows, new Set(), reviewed, active)
  expect(queued.kind).toBe('created')
  const operations = queued.operations
  expect(operations).toHaveLength(54)
  expect(operations[0].batch_id).toBeTruthy()
  expect(new Set(operations.map(op => op.batch_id)).size).toBe(1)
  expect(operations.map(op => op.client_seq)).toEqual(Array.from({ length: 54 }, (_, i) => i + 2))
  expect(operations.slice(0, 2).map(op => op.expect)).toEqual([{ rev: 4 }, { after_op: first.operation.op_id }])
  expect(splitSubmitBatches({ classId: scope.classId, operations }).bodies.map(body => JSON.parse(body).ops.length)).toEqual([50, 4])
  expect(await listOperations(db, other)).toEqual([])
  expect((await readCommentData(db, other)).confirmed.find(entry => entry.entity === 'comment').value.comment).toBe('測試另一班')
}))

test.each([
  ['名冊配對', db => load(db, [{ ...student(1, { name: '測試09' }), rev: 2 }])],
  ['確認學期', db => load(db, [{ ...setting('currentSemester', '115-1'), rev: 2 }])],
  ['評語鎖定', db => load(db, [comment(1, { comment_locked: true })])],
  ['評語版本', db => load(db, [comment(1, { observation: '測試變更' }, 2)])],
  ['評量版本', db => load(db, [assessment(1, { group_activity: '測試變更' }, 2)])],
])('核對後%s更新時，回滾整批及序號', (_title, change) => withDb(async db => {
  const parsed = await parse([sampleRow(1, { AN: '測試評語', AI: '測試活動' }), sampleRow(2, { AN: '測試評語' })])
  const before = planCommentImport(parsed.rows, await readCommentData(db, scope), scope)
  const transaction = db.transaction.bind(db)
  let competing
  const spy = vi.spyOn(db, 'transaction').mockImplementation((stores, mode, options) => {
    if (mode === 'readwrite') {
      spy.mockRestore()
      competing = change(db)
    }
    return transaction(stores, mode, options)
  })
  try {
    expect(await queueSchoolCommentImport(db, scope, parsed.rows, new Set(), before, active)).toMatchObject({ kind: 'stale' })
    expect(competing).toBeDefined()
    await competing
  } finally {
    spy.mockRestore()
  }
  expect(await listOperations(db, scope)).toEqual([])
  const current = planCommentImport(parsed.rows, await readCommentData(db, scope), scope)
  const result = await queueSchoolCommentImport(db, scope, parsed.rows, new Set(), current, active)
  expect(result).toMatchObject({ kind: 'created', operations: [{ client_seq: 1 }, ...current.items.slice(1).map(() => ({}))] })
}))

test('第二筆儲存失敗或交易中失效均回滾，換登入不得落地', () => withDb(async db => {
  const parsed = await parse([sampleRow(1, { AN: '測試評語', AI: '測試活動' })])
  const before = planCommentImport(parsed.rows, await readCommentData(db, scope), scope)
  const add = IDBObjectStore.prototype.add
  const write = vi.spyOn(IDBObjectStore.prototype, 'add')
  let count = 0
  write.mockImplementation(function (...args) {
    if (this.name === 'queuedOps' && ++count === 2) throw new DOMException('測試寫入失敗', 'QuotaExceededError')
    return add.apply(this, args)
  })
  try {
    expect(await queueSchoolCommentImport(db, scope, parsed.rows, new Set(), before, active)).toMatchObject({ kind: 'failed' })
  } finally {
    write.mockRestore()
  }
  expect(await listOperations(db, scope)).toEqual([])
  const controller = new AbortController()
  const put = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (...args) {
    const request = add.apply(this, args)
    if (this.name === 'queuedOps') request.addEventListener('success', () => controller.abort(), { once: true })
    return request
  })
  try {
    expect(await queueSchoolCommentImport(db, scope, parsed.rows, new Set(), before, () => !controller.signal.aborted,
      controller.signal)).toMatchObject({ kind: 'inactive' })
  } finally {
    put.mockRestore()
  }
  expect(await listOperations(db, scope)).toEqual([])
  const expired = new Date(Date.now() - 1000).toISOString()
  await saveLocalLogin(db, { accountId: scope.accountId, expiresAt: expired })
  expect(await queueSchoolCommentImport(db, scope, parsed.rows, new Set(), before, active)).toEqual({ kind: 'inactive' })
  expect(await listOperations(db, scope)).toEqual([])
  await saveLocalLogin(db, { accountId: '測試另一帳號', expiresAt: new Date(Date.now() + 60000).toISOString() })
  expect(await queueSchoolCommentImport(db, scope, parsed.rows, new Set(), before, active)).not.toMatchObject({ kind: 'created' })
  expect(await listOperations(db, scope)).toEqual([])
}))

test('出列顯示待確認，收據、確認列、操作流水及拒收各有獨立證據', () => withDb(async db => {
  const parsed = await parse([sampleRow(1, { AN: '測試評語', AI: '測試活動' })])
  const before = planCommentImport(parsed.rows, await readCommentData(db, scope), scope)
  const { operations: [first, second] } = await queueSchoolCommentImport(db, scope, parsed.rows, new Set(), before, active)
  expect(importOperationResult(await readCommentData(db, scope), first)).toBe('待送')
  const remove = (op, note) => runStorageTransaction(db, ['localLogin', 'queuedOps', 'queuedTargets', 'needsAttention'],
    'readwrite', tx => removeOperationInTransaction(tx, scope, op.op_id, note))
  await remove(first)
  await remove(second, { code: 'STALE_STATE' })
  const data = await readCommentData(db, scope)
  expect(importOperationResult(data, first)).toBe('結果待確認')
  expect(importOperationResult(data, second)).toBe('拒收')
  expect(importOperationResult(data, first, '成立')).toBe('成立')
  expect(importOperationResult({ ...data, stream: [{ op_id: first.op_id }] }, first)).toBe('成立')
  expect(importOperationResult({ ...data, confirmed: [{ ...assessment(1, {}), last_op_id: first.op_id }] }, first)).toBe('成立')
}))
