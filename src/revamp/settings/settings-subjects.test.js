import { expect, test } from 'vitest'
import { settingsSnapshot } from './settings-data.js'
import { draftOperations } from './settings-write.js'

test('首次儲存科目從零版次送設定，空清單有科目專用錯誤', () => {
  const base = settingsSnapshot([]).byAddress.get('subjects')
  expect(base).toEqual({
    value: ['國語', '數學', '英語', '社會', '自然'], expect: { rev: 0 }, lastOp: undefined, incomplete: false,
  })
  const build = value => draftOperations(new Map([['subjects', { base, value }]]), 'synthetic-class')
  const value = ['國語', '合成科目']
  expect(build(value)).toEqual({
    items: [{ type: 'setting.set', input: { key: 'subjects', value } }],
    touched: new Map([['subjects', { base, value }]]),
  })
  expect(build([])).toEqual({ problem: '至少保留一個科目' })
})
