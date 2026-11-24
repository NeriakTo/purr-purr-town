import { describe, expect, it } from 'vitest'
import sample from '../docs/revamp/frontend-queue/samples/read-state.json'
import { DEMO_ROWS } from '../src/revamp/testing/demo/demo-class.js'
import { confirmationRow, currencyRow, updatedRow } from '../src/revamp/testing/hooks/plaza.js'

// 村民廣場測試入口寫的列：形狀和後端樣本同一種實體相同；改既有的列時版本加 1、只改指定的欄位。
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

const demo = entity => DEMO_ROWS.find(row => row.entity === entity)

describe('村民廣場測試入口寫的列', () => {
  it('改村民、小隊、帳戶：鍵集合和樣本相同，版本加 1，只改指定的欄位', () => {
    const student = updatedRow(demo('student'), { enrollment_status: 'home_study', group_key: null })
    const group = updatedRow(demo('group'), { leader_student_id: null })
    const account = updatedRow(demo('account'), { balance: 90 })
    for (const row of [student, group, account]) expectSampleShape(row)
    expect(student.rev).toBe(demo('student').rev + 1)
    expect(student.value).toEqual({ ...demo('student').value, enrollment_status: 'home_study', group_key: null })
    expect(account.value).toEqual({ ...demo('account').value, balance: 90 })
  })

  it('貨幣設定列：值包在 value.value 裡，鍵集合和樣本相同', () => {
    const currency = sampleByEntity.get('setting').value.value
    const row = currencyRow(currency)
    expectSampleShape(row)
    expect(row).toEqual({ entity: 'setting', key: { key: 'currency' }, rev: 1, value: { value: currency } })
  })

  it('確認列：學生點收提議與小野暫緩兩種，鍵集合都和樣本相同', () => {
    const proposal = confirmationRow({ confirmationId: 'c1', taskId: 't1', studentId: 's1', createdAt: '2026-11-25T00:00:00.000Z' })
    const held = confirmationRow({ confirmationId: 'c2', kind: 'agent_held', createdAt: '2026-11-25T00:00:00.000Z' })
    for (const row of [proposal, held]) expectSampleShape(row)
    expect(proposal.value).toMatchObject({ kind: 'leader_proposal', status: 'pending', task_id: 't1', student_id: 's1', proposed_status: 'on_time' })
    expect(held.value).toMatchObject({ kind: 'agent_held', status: 'pending', task_id: null, student_id: null, proposed_status: null })
  })
})
