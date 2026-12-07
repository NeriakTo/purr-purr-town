import { expect, test } from 'vitest'
import { actionLabel } from './agent-history-model.js'

test('作業與訂正動作只接上成員帶的作業名稱或輪次', () => {
  expect.soft(actionLabel({ type: 'task.create' })).toBe('新增作業')
  expect.soft(actionLabel({ type: 'correction.require', task_title: null })).toBe('要求訂正')
  expect.soft(actionLabel({ type: 'correction.require', round: 2 })).toBe('要求訂正 第 2 輪')
  expect.soft(actionLabel({ type: 'task.create', task_title: '合成作業甲' })).toBe('新增作業 合成作業甲')
  expect(actionLabel({ type: 'correction.require', task_title: '合成作業甲', round: 2 }))
    .toBe('要求訂正 合成作業甲 · 第 2 輪')
})
