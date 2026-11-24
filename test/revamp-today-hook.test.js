import { describe, expect, it } from 'vitest'
import sample from '../docs/revamp/frontend-queue/samples/read-state.json'
import { changedTaskRow, taskTypesRow } from '../src/revamp/testing/hooks/today.js'

// 今日任務測試入口寫的列：形狀和後端樣本同一種實體相同；改既有的列時版本加 1、只改指定的欄位。
const sampleByEntity = new Map()
for (const row of sample.rows) if (!sampleByEntity.has(row.entity)) sampleByEntity.set(row.entity, row)
const keysOf = value => Object.keys(value).sort()

function expectSampleShape(row) {
  const reference = sampleByEntity.get(row.entity)
  expect(reference, `樣本裡有 ${row.entity}`).toBeDefined()
  expect(keysOf(row)).toEqual(['entity', 'key', 'rev', 'value'])
  expect(keysOf(row.key), `${row.entity} 的 key`).toEqual(keysOf(reference.key))
  expect(keysOf(row.value), `${row.entity} 的 value`).toEqual(keysOf(reference.value))
}

const sampleTask = sample.rows.find(row => row.entity === 'task')

describe('今日任務測試入口寫的列', () => {
  it('改作業列：鍵集合和樣本相同，版本加 1，只改指定的欄位', () => {
    const row = changedTaskRow(sampleTask, { title: '數學習作', page_text: 'p.12', published_on: '2026-11-20' })
    expectSampleShape(row)
    expect(row.rev).toBe(sampleTask.rev + 1)
    expect(row.value).toEqual({ ...sampleTask.value, title: '數學習作', page_text: 'p.12', published_on: '2026-11-20' })
  })

  it('改作業列只能改標題、頁碼、發布日、截止日、作廢', () => {
    for (const field of ['title', 'page_text', 'published_on', 'due_on', 'voided']) {
      expect(() => changedTaskRow(sampleTask, { [field]: null })).not.toThrow()
    }
    expect(() => changedTaskRow(sampleTask, { task_type: '考試' })).toThrow(TypeError)
    expect(() => changedTaskRow(sampleTask, null)).toThrow(TypeError)
  })

  it('任務類型設定列：值包在 value.value 裡，鍵集合和樣本相同', () => {
    const list = ['考試', '作業']
    const row = taskTypesRow(list)
    expectSampleShape(row)
    expect(row).toEqual({ entity: 'setting', key: { key: 'taskTypes' }, rev: 1, value: { value: list } })
    const reference = sample.rows.find(item => item.entity === 'setting' && item.key.key === 'taskTypes')
    expect(keysOf(taskTypesRow(list, 2))).toEqual(keysOf(reference))
    expect(taskTypesRow(list, 2).rev).toBe(2)
  })
})
