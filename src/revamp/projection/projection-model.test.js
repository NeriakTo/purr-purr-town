import { expect, it } from 'vitest'
import { buildProjection } from './projection-model.js'
import { assignmentSummary, withTaskAssignments } from '../read/task-assignments.js'

function task(id, due, { title = '測試01', published = '2026-12-30', page, voided } = {}) {
  return { entity: 'task', key: { task_id: id }, value: {
    title, due_on: due, published_on: published, page_text: page, voided,
  } }
}

it('以裝置日跨年分欄，排序保留同名 ID 及頁碼，排除今日、舊日、作廢及無效日', () => {
  const rows = [
    task('z', '2027-01-02'), task('e', '2027-01-01', { title: '測試02' }), task('b', '2027-01-01'),
    task('a', '2027-01-01', { page: 'p.12', published: '2026-12-27' }), task('c', '2027-01-01'),
    task('d', '2027-01-02', { title: '測試03', published: '2026-12-27' }), task('y', '2027-03-01'),
    task('today', '2026-12-31'), task('past', '2026-12-30'), task('void', '2027-01-01', { voided: true }),
    task('missing', undefined), task('bad', '2027-02-30'), task('bad-month', '2027-13-01'),
    { ...task('student', '2027-01-01'), entity: 'student' },
  ]
  const { tomorrow, later } = buildProjection(rows, '2026-12-31')
  expect(tomorrow.map(item => item.id)).toEqual(['a', 'b', 'c', 'e'])
  expect(tomorrow[0].title).toBe('測試01 p.12')
  expect(later.map(({ id, dueLabel }) => [id, dueLabel])).toEqual([['d', '1/2'], ['z', '1/2'], ['y', '3/1']])
  expect(buildProjection(rows, '2027-01-01').tomorrow.map(item => item.id)).toEqual(['d', 'z'])
})

it('投影帶出部分指派人數，排除全班與缺少指派證據的任務', () => {
  const students = ['a', 'b', 'c'].map(student_id => ({
    entity: 'student', key: { student_id }, value: { enrollment_status: 'enrolled' },
  }))
  const date = '2027-01-01'
  const partial = { ...task('partial', date), assignmentEvidence: { assignees: new Set(['a', 'b']) } }
  const all = { ...task('all', date), assignmentEvidence: { assignees: new Set(['a', 'b', 'c']) } }
  const unknown = { ...task('unknown', date), assignmentEvidence: null }
  const receipt = { ...task('receipt', date), assignmentEvidence: { receipt: true } }
  const submission = {
    entity: 'submission', key: { task_id: 'receipt', student_id: 'a' }, value: { status: 'leave', assignment_active: true },
  }
  const { tomorrow } = buildProjection([...students, partial, all, unknown, receipt, submission], '2026-12-31')
  expect(tomorrow.map(({ id, partialAssigneeCount }) => [id, partialAssigneeCount]))
    .toEqual([['all', null], ['partial', 2], ['receipt', 1], ['unknown', null]])
})

const student = (student_id, enrollment_status = 'enrolled') => ({
  entity: 'student', key: { student_id }, value: { enrollment_status },
})
const publish = (assignee_ids, publishForClass) => ({
  type: 'task.create', payload: { task_id: 'assignment', assignee_ids }, publishForClass,
})
const submission = (student_id, assignment_active) => ({
  entity: 'submission', key: { task_id: 'assignment', student_id },
  value: { status: 'pending', assignment_active },
})
const roster = [student('a'), student('b'), student('c', 'archived')]

it.each([
  ['舊作業只有後補繳交紀錄', [], [submission('a', true), submission('b', false)], null, '選了 1 人'],
  ['建立作業未帶指派名單', [publish(undefined)], [submission('a', true), submission('b', false)], null, '選了 1 人'],
  ['全班發布展開成全名冊', [publish(['a', 'b'])], [], null, '全班'],
  ['發布名單涵蓋全班但有一筆繳交停用', [publish(['a', 'b'])], [submission('b', false)], 1, '選了 1 人'],
  ['全班發布後新增村民', [publish(['a'], true)], [], null, '選了 1 人'],
  ['部分指派只算目前在學的村民', [publish(['a', 'c'])], [], 1, '選了 1 人'],
  ['在學村民的繳交資料讀不齊', [publish(['a'])], [{ ...submission('a', true), incomplete: true }], null, ''],
])('%s時投影與任務總覽各自顯示正確', (_, operations, marks, count, summary) => {
  const rows = [{ ...task('assignment', '2027-01-01'), rev: 2 }, ...roster, ...marks]
  const decorated = withTaskAssignments(rows, rows, operations, [], { readSyncedSeq: 1, seenSeq: 1 })
  expect(assignmentSummary(decorated, decorated[0])).toBe(summary)
  expect(buildProjection(decorated, '2026-12-31').tomorrow[0].partialAssigneeCount).toBe(count)
})

it('部分指派對象都已轉出或停用時投影不標示人數', () => {
  const rows = [{ ...task('assignment', '2027-01-01'), rev: 2 }, ...roster, student('d', 'transferred')]
  const decorated = withTaskAssignments(rows, rows, [publish(['c', 'd'])], [], { readSyncedSeq: 1, seenSeq: 1 })
  expect(assignmentSummary(decorated, decorated[0])).toBe('選了 0 人')
  expect(buildProjection(decorated, '2026-12-31').tomorrow[0].partialAssigneeCount).toBeNull()
})
