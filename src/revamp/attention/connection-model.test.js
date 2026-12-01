import { expect, it } from 'vitest'
import { lineOf } from './connection-model.js'

it('作業點收列顯示作業名稱和要記的狀態，找不到作業時顯示動作名稱', () => {
  const task_id = '測試作業01'
  const connection = { entities: { task: [{
    key: { task_id }, value: { title: '數學習作', page_text: 'p.12' },
  }] } }
  const operation = { type: 'submission.set_status', payload: { task_id, status: 'on_time' } }

  expect(lineOf(connection, operation).action).toBe('數學習作 p.12 記準時')
  expect(lineOf({ entities: {} }, operation).action).toBe('作業點收')
})
