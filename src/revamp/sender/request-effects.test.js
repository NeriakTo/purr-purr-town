import { expect, it } from 'vitest'
import { committedReceiptEvent } from './request-effects.js'

const scope = { accountId: 'account-a', classId: 'room-a' }
const operation = { op_id: 'operation-a', type: 'points.apply_rule' }
const receipt = { status: 'committed', op_id: operation.op_id, op_type: operation.type, result: { noop: false } }

it('成立通知照帶警告陣列及既有欄位', () => {
  const warnings = [{ code: 'POSSIBLE_DUPLICATE' }]
  const event = committedReceiptEvent(scope, operation, { ...receipt, warnings })
  expect(event).toEqual({ ...scope, op_id: operation.op_id, type: operation.type, result: receipt.result, warnings })
  expect(event.warnings).toBe(warnings)
})

it('空陣列原樣交付，缺漏或非陣列的警告可讀為空陣列', () => {
  const warnings = []
  expect(committedReceiptEvent(scope, operation, { ...receipt, warnings }).warnings).toBe(warnings)
  for (const value of [undefined, null, { code: 'POSSIBLE_DUPLICATE' }]) {
    const event = committedReceiptEvent(scope, operation, { ...receipt, warnings: value })
    expect(event).toHaveProperty('warnings', [])
    expect({ ...event }).toEqual({ ...scope, op_id: operation.op_id, type: operation.type, result: receipt.result })
  }
})

it.each([{ status: 'rejected' }, { op_id: 'operation-b' }, { op_type: 'points.adjust' }])(
  '不為不相符的收據發出成立通知 %j', patch => {
    expect(committedReceiptEvent(scope, operation, { ...receipt, ...patch })).toBeUndefined()
  },
)
