import { expect, it } from 'vitest'
import { attentionSections, lineOf } from './connection-model.js'

it('待處理面板對同格拒收優先顯示座位表原因', () => {
  const operation = { type: 'seating.save', payload: { seats: { '0_0': '學生' }, objects: { '0_0': 'door' } } }
  const latest = { operation, code: 'INVALID_PAYLOAD', reason: 'INVALID_PAYLOAD', programmerError: true }
  const connection = { operations: [], entities: {}, groups: [{ latest, members: [latest], actions: [] }] }
  const item = () => attentionSections(connection).sections[0].items[0]
  expect(item()).toMatchObject({ programmerError: false, line: { reason: '同一格不能同時放學生和物件' } })
  operation.payload.objects = { '0_1': 'door' }
  expect(item()).toMatchObject({ programmerError: true, line: { reason: '系統無法處理這筆紀錄' } })
})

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

it.each([['correction.redo', '退回重訂'], ['correction.set_due', '改期限']])(
  '%s 的面板由輪次識別學生、作業及版本回饋', (type, name) => {
    const operation = { type, payload: { correction_id: '測試輪' } }
    const connection = { operations: [], entities: {
      correction: [{ key: { correction_id: '測試輪' }, value: { task_id: '作業', student_id: '學生', round: 2 } }],
      task: [{ key: { task_id: '作業' }, value: { title: '測試作業', page_text: 'p.8' } }],
      student: [{ key: { student_id: '學生' }, value: { name: '測試07', seat_number: 7 } }],
    } }
    expect(lineOf(connection, operation, 'STALE_STATE')).toMatchObject({
      action: '測試作業 p.8 · ' + name, subject: '7 測試07', reason: '訂正狀態已更新。',
    })
  })
