import { withRequestClass } from '../storage/queue-storage.js'
import { withScopeLogin } from '../session/login-identity.js'
import { CLASS_STATUS_OPERATION } from '../data/class-write-policy.js'
import { isAvatarUpdate } from '../avatar/roster-avatars.js'

export function notify(callback, value) {
  try {
    // 通知是交易完成後的副作用，呼叫端出錯不能讓已提交的回應再寫一次。
    void Promise.resolve(callback?.(value)).catch(() => {})
  } catch {
    // 通知失敗留給呼叫端自行處理。
  }
}

export function committedReceiptEvent(scope, operation, receipt) {
  if (receipt?.status !== 'committed' || receipt.op_id !== operation?.op_id ||
      (receipt.op_type != null && receipt.op_type !== operation.type)) return
  const event = { ...scope, op_id: operation.op_id, type: operation.type, result: receipt.result }
  // 收據有警告才帶 warnings；沒有時事件形狀與原本相同。
  if (Array.isArray(receipt.warnings) && receipt.warnings.length) event.warnings = receipt.warnings
  const bound = operation.type === 'class.create' || operation.type === CLASS_STATUS_OPERATION || isAvatarUpdate(operation)
  return withScopeLogin(event, bound ? scope.login : null)
}

const expiredCodes = new Set(['AUTH_REQUIRED', 'AUTH_EXPIRED'])

export async function markExpiredRequest(markRequiresLogin, actions, token, login, scope, markClassRequiresLogin) {
  if (!markRequiresLogin || !actions.some(action => expiredCodes.has(action.code))) return
  try {
    if (markClassRequiresLogin) await markClassRequiresLogin(token, login, scope)
    else if (login?.workspaceId) await markRequiresLogin(token, login)
    else await markRequiresLogin(token)
  } catch {
    // 登入紀錄寫入失敗仍須照原回應處置。
  }
}

export async function sendOperationRequest(transport, path, token, bodyText, scope) {
  try {
    return await transport.send(withRequestClass({ path, token, bodyText }, scope))
  } catch {
    return { kind: 'lost', reason: 'fetch_failed' }
  }
}

export function requestFailure(error) {
  switch (error?.code) {
    case 'ACCOUNT_MISMATCH': return { kind: 'account_mismatch' }
    case 'STALE_LOGIN': return { kind: 'account_mismatch' }
    case 'LOGIN_REQUIRED': return { kind: 'login_required' }
    default: return { kind: 'storage_error' }
  }
}

export function requireRequestLogin(login, accountId) {
  if (!login) return { kind: 'login_required' }
  if (login.accountId !== accountId) return { kind: 'account_mismatch' }
  if (!login.token) return { kind: 'login_required' }
}
