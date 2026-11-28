import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { buildBoard, parseSeats, payState } from './board-model.js'

const date = '2026-11-15'
const student = (id, seat_number, enrollment_status = 'enrolled') => ({
  entity: 'student', key: { student_id: id }, value: { name: id, seat_number, enrollment_status },
})
const rows = [
  student('a', 3), student('b', 12), student('c', 20, 'withdrawn'),
  { entity: 'job', key: { job_id: 'd' }, value: { title: '值日生', salary: 83 } },
  { entity: 'setting', key: { key: 'dutyJobId' }, value: { value: 'd' } },
  { entity: 'duty', key: { date }, value: { student_ids: ['b', 'a'] } },
  { entity: 'duty', key: { date: '2026-11-18' }, value: { student_ids: ['c'] } },
  { entity: 'announcement', key: { announcement_id: 'a' }, rev: 1, value: { text: '兩行\n公告', color: null, rotation: 5 } },
  { entity: 'announcement', key: { announcement_id: 'b' }, value: { text: '已撤下', removed: true } },
]

test('整班資料依日期及值日職務定位，公告保留原換行並限制畫面角度', () => {
  const board = buildBoard(rows, date)
  expect(board).toMatchObject({ jobId: 'd', roster: ['b', 'a'], jobs: [{ id: 'd', title: '值日生', salary: 83 }] })
  expect(board.notes).toEqual([{
    id: 'a', text: '兩行\n公告', color: 0, rotation: 2, rawColor: null, rawRotation: 5, rev: 1,
  }])
  expect(buildBoard(rows.slice(0, 3), date)).toMatchObject({ jobId: null, jobs: [], roster: [], notes: [] })
  expect(buildBoard(rows.slice(0, 5), date)).toMatchObject({ jobId: 'd', roster: [], notes: [] })
})

test('座號接受全半形分隔與重複值，遇未知名單整份拒絕', () => {
  const { students } = buildBoard(rows, date)
  expect(parseSeats('3 12，3、12,3', students)).toEqual(['a', 'b'])
  for (const input of ['', '3 4', '3 20', '3 abc', '3 12.0', '3 1e1']) {
    expect(parseSeats(input, students)).toBeNull()
  }
  expect(parseSeats('3', [])).toBeNull()
})

test('待送沒有成立薪資，即使部分人之前已發，薪資只依成立的每人金額', () => {
  expect(payState(['a', 'b'], { a: 83 }, true)).toEqual({ kind: 'pending' })
  expect(payState(['a', 'b'], { a: 83 }, false)).toEqual({ kind: 'unpaid' })
  expect(payState(['a', 'b'], { a: 83, b: 83 }, false)).toEqual({ kind: 'paid', amount: 83 })
  expect(payState(['a', 'b'], { a: 83, b: 90 }, false)).toEqual({ kind: 'paid' })
})

test.each([
  ['icons/board.png', '899e8ffd450d63562175ad6764e0fb9b6b264403638501d523353c4444203e56', 20],
  ['icons/board@2x.png', '41d302564ca7ede2068594154de8744b9f0e9af3700c35383a3a2ae5577bf466', 40],
  ['../ui/v4/board.svg', '3998954f5bfb84ecebeacf4201b536093413482eca715371e4e097660f4196db'],
])('素材 %s 與設計原檔逐位元相同', (file, digest, size) => {
  const asset = readFileSync(new URL(file, import.meta.url))
  expect(createHash('sha256').update(asset).digest('hex')).toBe(digest)
  if (size) expect([asset.readUInt32BE(16), asset.readUInt32BE(20)]).toEqual([size, size])
})
