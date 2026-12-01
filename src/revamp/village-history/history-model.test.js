import { expect, it } from 'vitest'
import { buildTaskOverview } from '../task-overview/task-overview-model.js'
import { filterHistory, historyCards, historyCandidates, historyDay, historyPlan, sameHistoryBasis } from './history-model.js'

import { historySummary } from './history-result.js'

const task = (id, due, value = {}, rev = 1) => ({
  entity: 'task', key: { task_id: id }, rev, value: { title: id, task_type: '作業', due_on: due, ...value },
})
const student = (id, seat_number, enrollment_status) => ({
  entity: 'student', key: { student_id: id }, rev: 1, value: { seat_number, name: '測試' + id, enrollment_status },
})
const submission = (task_id, student_id, status, value = {}) => ({
  entity: 'submission', key: { task_id, student_id }, rev: 1, value: { status, ...value },
})
const rows = [
  student('01', 1, 'enrolled'), student('02', 2, 'enrolled'), student('03', 3, 'home_study'),
  student('04', 4, 'transferred'), student('05', 5, 'enrolled'),
  task('測試ABC', '2026-11-29'), task('測試訂正', '2026-11-28', { task_type: '訂正' }, null),
  task('測試考試', '2026-11-27', { task_type: '考試' }),
  task('測試今日', '2026-11-30'), task('測試未來', '2026-12-01'),
  task('測試作廢', '2026-11-29', { voided: true }),
  submission('測試ABC', '01', 'on_time'), submission('測試ABC', '02', 'missing'),
  submission('測試ABC', '05', 'pending', { assignment_active: false }),
  ...['01', '02', '05'].map(id => submission('測試考試', id, 'exempt')),
]
const overview = buildTaskOverview({ confirmed: rows, rows, effects: [{ status: 'legacy_unresolved',
  task_id: '測試ABC', student_id: '02' }] })

it('裝置午夜切換已截止資格，未完成在前且截止日由新到舊', () => {
  const clientDay = historyDay(new Date(2026, 10, 30, 0, 0))
  expect(clientDay).toBe('2026-11-30')
  expect(historyDay(new Date(2026, 10, 29, 23, 59, 59))).toBe('2026-11-29')
  expect(historyCards(overview, clientDay).map(card => card.id)).toEqual(['測試ABC', '測試訂正', '測試考試'])
  expect(historyCards(overview, '2026-11-29').map(card => card.id)).toEqual(['測試訂正', '測試考試'])
})

it('沿在籍與不參與口徑計數，零分母及缺版本可查', () => {
  const [a, b, c] = historyCards(overview, '2026-11-30')
  expect(a.people.map(person => [person.name, person.restricted])).toEqual([['測試01', false], ['測試02', true]])
  expect([a.done, a.total, c.done, c.total]).toEqual([1, 2, 0, 0])
  expect([b.type, b.version, b.exportable]).toEqual(['訂正', null, false])
})

it('搜尋大小寫與首尾空白、起訖含端點、單邊日期、類型與空集合', () => {
  const cards = historyCards(overview, '2026-11-30')
  const ids = filters => filterHistory(cards, filters).map(card => card.id)
  expect(ids({ search: '  abc ' })).toEqual(['測試ABC'])
  expect(ids({ start: '2026-11-28', end: '2026-11-29' })).toEqual(['測試ABC', '測試訂正'])
  expect(ids({ end: '2026-11-28' })).toEqual(['測試訂正', '測試考試'])
  expect(ids({ start: '2026-11-29', type: '訂正' })).toEqual([])
  expect(ids({ start: '2026-11-29', end: '2026-11-28' })).toEqual([])
  expect(historyCards({ active: [] }, '2026-11-30')).toEqual([])
})

it('沿臺灣日期含發布當日，隱藏其他扣分的推薦並在展開後排第一', () => {
  const published = '2026-11-29'
  const root = { effective_amount: -5, default_listed: true, effective_at: '2026-11-28T16:00:00.000Z' }
  const effect = { candidates: [
    { ...root, transaction_id: 'before', effective_at: '2026-11-28T15:59:59.999Z' },
    { ...root, transaction_id: 'included' },
    { ...root, transaction_id: 'recommended', default_listed: false, suggested: true },
    { ...root, transaction_id: 'bad', effective_at: null },
    { ...root, transaction_id: 'zero', effective_amount: 0 },
  ] }
  const ids = all => historyCandidates(effect, published, all).map(candidate => candidate.transaction_id)
  expect(ids(false)).toEqual(['included'])
  expect(ids(true)).toEqual(['recommended', 'included'])
  expect(historyCandidates({ candidates: [] }, published, true)).toEqual([])
})

it('同值不送，批次讓未裁決列保留，補交可送，缺版本不可選', () => {
  const [, person] = overview.active.find(card => card.id === '測試ABC').people
  const ordinary = { ...person, id: '03', restricted: false }
  const missingVersion = { ...ordinary, id: '04', version: null }
  expect(historyPlan([person, ordinary, missingVersion], 'on_time'))
    .toEqual({ allowed: [ordinary], restricted: [person], unavailable: [missingVersion] })
  expect(historyPlan([person, ordinary], 'makeup').allowed).toEqual([person, ordinary])
  expect(historyPlan([person, ordinary], 'missing').allowed).toEqual([])
})

it('版本、狀態、提議或效果改變時不沿用選人當下的基準', () => {
  const person = { version: { rev: 1 }, status: 'missing', proposal: null, proposalVersion: null, restricted: true }
  expect(sameHistoryBasis(person, { ...person, version: { rev: 1 } })).toBe(true)
  for (const patch of [{ version: { rev: 2 } }, { status: 'makeup' }, { proposal: 'late' },
    { proposalVersion: 'other' }, { restricted: false }]) {
    expect(sameHistoryBasis(person, { ...person, ...patch })).toBe(false)
  }
})

const resolve = { type: 'legacy_effect.resolve', op_id: 'resolve', payload: { effect_id: 'a' } }
const update = { type: 'submission.set_status', op_id: 'update' }
const committed = (result, warnings = []) => ({ kind: 'committed', receipt: { result, warnings } })
const pending = { kind: 'pending' }
const rejected = code => ({ kind: 'rejected', attention: { code } })

it('雙收據分開計數，未定案不復原，部分成立保留裁決並給對應拒收文字', () => {
  const result = { taskId: 'a', operations: [resolve, update], estimates: [null, null] }
  expect(historySummary(result, [committed({}), pending])).toMatchObject({ committed: 1, pending: 1, restorable: false })
  expect(historySummary(result, [committed({}), rejected('STALE_STATE')])).toMatchObject({
    committed: 1, pending: 0, restorable: false, error: '這筆舊扣分已裁決，狀態未改成。',
  })
  expect(historySummary(result, [rejected('TX_NOT_REVERSIBLE'), rejected('STALE_STATE')])).toMatchObject({
    committed: 0, restorable: false, error: '這一筆扣分現在不能連結，請重新選擇。',
  })
})

it('結果只用同筆真收據的扣分、退款及舊日警告，預估與復原分開', () => {
  const result = { taskId: 'a', operations: [update], estimates: [4] }
  expect(historySummary(result, [pending])).toMatchObject({ pending: 1, estimate: 4, restorable: true })
  const evidence = { noop: false, effects_added: [], effects_reversed: [
    { event: 'submission.missing', subject_key: 'a', effective_amount: -7 },
    { event: 'submission.missing', subject_key: 'b', effective_amount: -999 },
  ] }
  expect(historySummary(result, [committed(evidence, [{ code: 'LEGACY_DAY_NO_DAILY_QUEST' }])]))
    .toMatchObject({ committed: 1, refund: 7, estimate: 0, oldDay: true, restorable: true })
  expect(historySummary(result, [committed({ noop: false })])).toMatchObject({ refund: 0, oldDay: false })
  expect(historySummary(result, [committed({ noop: true })])).toMatchObject({ committed: 0, restorable: false })
  expect(historySummary(result, [rejected('LEGACY_EFFECT_UNRESOLVED')])).toMatchObject({
    error: '這筆作業有尚未處理的舊扣分。',
  })
})
