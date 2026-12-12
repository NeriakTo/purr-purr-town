import { expect, test } from 'vitest'
import { destinationChanges, destinationPanel, originalValue } from './comment-destination.js'

test('保留內容不同的欄與原值', () => {
  expect(destinationChanges([{ field: 'motto', before: '合成相同', after: '合成相同' },
    { field: 'comment', before: '', after: '合成修改' },
    { field: 'comment_locked', before: false, after: true }])).toEqual([
    { field: 'comment', before: '' }, { field: 'comment_locked', before: false },
  ])
})

test('初始分頁繼承評語、鎖定與評量異動種類', () => {
  const records = { field: 'group_activity', before: '' }
  const behavior = { field: 'environment_suggestion', before: '' }
  expect(destinationPanel({ kind: 'comment', changes: [] })).toBe('comment')
  expect(destinationPanel({ kind: 'lock', changes: [] })).toBe('comment')
  expect(destinationPanel({ kind: 'assessment', changes: [] })).toBe('behavior')
  expect(destinationPanel({ kind: 'assessment', changes: [records] })).toBe('records')
  expect(destinationPanel({ kind: 'assessment', changes: [behavior] })).toBe('behavior')
  expect(destinationPanel({ kind: 'assessment', changes: [records, behavior] })).toBe('behavior')
})

test('原值保留文字換行並翻譯空白和鎖定旗標', () => {
  expect(['', true, false, '部分符合', '合成原文\n合成續行'].map(originalValue)).toEqual([
    '（空白）', '已鎖定', '未鎖定', '部分符合', '合成原文\n合成續行',
  ])
})
