import { expect, it } from 'vitest'
import { buildProjection } from './projection-model.js'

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
