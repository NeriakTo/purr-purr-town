import { expect, it } from 'vitest'
import { committedReceiptEvent } from './request-effects.js'
import { withScopeLogin } from '../session/login-identity.js'

const scope = { accountId: 'account-a', classId: 'room-a' }
const operation = { op_id: 'operation-a', type: 'points.apply_rule' }
const receipt = { status: 'committed', op_id: operation.op_id, op_type: operation.type, result: { noop: false } }

it('成立通知照帶警告陣列及既有欄位', () => {
  const warnings = [{ code: 'POSSIBLE_DUPLICATE' }]
  const event = committedReceiptEvent(scope, operation, { ...receipt, warnings })
  expect(event).toEqual({ ...scope, op_id: operation.op_id, type: operation.type, result: receipt.result, warnings })
  expect(event.warnings).toBe(warnings)
})

it('沒有警告時不帶 warnings 欄位，事件形狀與原本相同', () => {
  for (const value of [[], undefined, null, { code: 'POSSIBLE_DUPLICATE' }]) {
    const event = committedReceiptEvent(scope, operation, { ...receipt, warnings: value })
    expect(event).toStrictEqual({ ...scope, op_id: operation.op_id, type: operation.type, result: receipt.result })
    expect(Object.getOwnPropertyNames(event)).not.toContain('warnings')
  }
})

it('封存成立通知攜帶發起登入及班級清除代次', () => {
  const login = { accountId: scope.accountId, workspaceId: '測試登入01' }
  const target = withScopeLogin({ ...scope, clearGeneration: 3 }, login)
  const entry = { ...operation, type: 'class.set_status' }
  const event = committedReceiptEvent(target, entry, { ...receipt, op_type: entry.type })
  expect(event.login).toMatchObject(login)
  expect(event.clearGeneration).toBe(3)
})

it.each([{ status: 'rejected' }, { op_id: 'operation-b' }, { op_type: 'points.adjust' }])(
  '不為不相符的收據發出成立通知 %j', patch => {
    expect(committedReceiptEvent(scope, operation, { ...receipt, ...patch })).toBeUndefined()
  },
)
