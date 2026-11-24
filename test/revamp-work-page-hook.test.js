import { describe, expect, it } from 'vitest'
import sample from '../docs/revamp/frontend-queue/samples/read-state.json'
import { DEMO_ROWS } from '../src/revamp/testing/demo/demo-class.js'
import { buildTaskRows, SEED_KINDS } from '../src/revamp/testing/hooks/work-page.js'

// 工作畫面測試入口造的作業列與繳交列：形狀和後端樣本同一種實體相同，人數照指定。
const sampleByEntity = new Map()
for (const row of sample.rows) if (!sampleByEntity.has(row.entity)) sampleByEntity.set(row.entity, row)
const keysOf = value => Object.keys(value).sort()

const students = DEMO_ROWS.filter(row => row.entity === 'student')
let nextId = 0
const newId = () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`

describe('工作畫面測試入口造的列', () => {
  it('作業列與繳交列的 key、value 鍵集合和樣本同一種實體相同', () => {
    const rows = buildTaskRows({ date: '2026-11-25', students, tasks: [{ counts: { on_time: 2, inactive: 1 } }], newId })
    expect(new Set(rows.map(row => row.entity))).toEqual(new Set(['task', 'submission']))
    for (const row of rows) {
      const reference = sampleByEntity.get(row.entity)
      expect(keysOf(row)).toEqual(['entity', 'key', 'rev', 'value'])
      expect(keysOf(row.key), `${row.entity} 的 key`).toEqual(keysOf(reference.key))
      expect(keysOf(row.value), `${row.entity} 的 value`).toEqual(keysOf(reference.value))
    }
  })

  it('照指定人數依座號分配狀態，其餘待收；none 沒有繳交列、inactive 是不參與', () => {
    const counts = { on_time: 3, late: 2, makeup: 1, pending: 1, missing: 2, leave: 1, exempt: 1, inactive: 2, none: 3 }
    const rows = buildTaskRows({ date: '2026-11-25', students, tasks: [{ counts }], newId })
    const [task, ...submissions] = rows
    expect(task.value).toMatchObject({ due_on: '2026-11-25', published_on: '2026-11-25', voided: false })
    expect(submissions).toHaveLength(25 - 3)
    const tally = {}
    for (const { value } of submissions) {
      const kind = value.assignment_active ? value.status : 'inactive'
      tally[kind] = (tally[kind] ?? 0) + 1
    }
    expect(tally).toEqual({ ...counts, none: undefined, pending: 1 + (25 - 16) })
    expect(submissions.map(row => row.key.student_id)).toEqual(students.slice(0, 13).concat(students.slice(16)).map(row => row.key.student_id))
    expect(SEED_KINDS).toEqual(['on_time', 'late', 'makeup', 'pending', 'missing', 'leave', 'exempt', 'inactive', 'none'])
  })

  it('指定的人數超過在學村民、或狀態名稱不對時丟錯', () => {
    expect(() => buildTaskRows({ date: '2026-11-25', students, tasks: [{ counts: { on_time: 26 } }], newId })).toThrow(RangeError)
    expect(() => buildTaskRows({ date: '2026-11-25', students, tasks: [{ counts: { done: 1 } }], newId })).toThrow(TypeError)
  })
})
