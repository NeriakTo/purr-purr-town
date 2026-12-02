import { expect, it } from 'vitest'
import { lineOf } from './connection-model.js'

it('作業點收列顯示作業名稱和要記的狀態，找不到作業時顯示動作名稱', () => {
  const task_id = '測試作業01'
  const operation = { type: 'submission.set_status', payload: { task_id, status: 'on_time' } }
  const connection = { operations: [operation], entities: { task: [{
    key: { task_id }, value: { title: '數學習作', page_text: 'p.12' },
  }] } }

  expect(lineOf(connection, operation).action).toBe('數學習作 p.12 記準時')
  expect(lineOf({ ...connection, entities: {} }, operation).action).toBe('作業點收')
  expect(lineOf({ ...connection, operations: [] }, operation, 'ORIGIN_FORBIDDEN').action).toBe('數學習作 p.12 · 作業點收')
})

it('作業待送中，點收列與發布列顯示待送發布的作業名稱和頁碼', () => {
  const task_id = '測試作業01'
  const publish = { type: 'task.create', payload: { task_id, title: '數學習作', page_text: 'p.12' } }
  const other = { type: 'task.create', payload: { task_id: '測試作業02', title: '國語習作', page_text: 'p.3' } }
  const checkin = { type: 'submission.set_status', payload: { task_id, status: 'on_time' } }
  const connection = { operations: [other, publish, checkin], entities: {} }

  expect([lineOf(connection, checkin).action, lineOf(connection, publish).action])
    .toEqual(['數學習作 p.12 記準時', '數學習作 p.12'])
})
