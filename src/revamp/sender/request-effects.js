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
  const warnings = Array.isArray(receipt.warnings) ? receipt.warnings : []
  if (warnings.length) return { ...event, warnings }
  // 無警告時，保留既有通知的可列舉欄位。
  return Object.defineProperty(event, 'warnings', { value: warnings })
}

const expiredCodes = new Set(['AUTH_REQUIRED', 'AUTH_EXPIRED'])

export async function markExpiredRequest(markRequiresLogin, actions, token) {
  if (!markRequiresLogin || !actions.some(action => expiredCodes.has(action.code))) return
  try {
    await markRequiresLogin(token)
  } catch {
    // 登入紀錄寫入失敗仍須照原回應處置。
  }
}

export async function sendOperationRequest(transport, path, token, bodyText) {
  try {
    return await transport.send({ path, token, bodyText })
  } catch {
    return { kind: 'lost', reason: 'fetch_failed' }
  }
}

export function requestFailure(error) {
  switch (error?.code) {
    case 'ACCOUNT_MISMATCH': return { kind: 'account_mismatch' }
    case 'LOGIN_REQUIRED': return { kind: 'login_required' }
    default: return { kind: 'storage_error' }
  }
}

export function requireRequestLogin(login, accountId) {
  if (!login) return { kind: 'login_required' }
  if (login.accountId !== accountId) return { kind: 'account_mismatch' }
  if (!login.token) return { kind: 'login_required' }
}
