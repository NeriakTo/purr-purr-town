import { parsePin, PIN_PERMISSION, PIN_SETTING, pinPermission } from '../pin/pin-data.js'
import { sameLogin } from './login-identity.js'
import {
  CLASS_DATA_STORES, clearDeviceClassDataInTransaction, countUnfinishedClassData,
  deleteDeviceSettingInTransaction, deleteLocalLoginInTransaction, getDeviceSetting, getDeviceSettingInTransaction,
  getLocalLogin, getLocalLoginInTransaction, isCurrentClassInTransaction, runStorageTransaction,
  saveAccountSettingInTransaction,
  saveDeviceSetting, saveDeviceSettingInTransaction, saveLocalLoginInTransaction,
} from '../storage/queue-storage.js'
import { modeKey } from '../student-mode/mode-key.js'

export { sameLogin } from './login-identity.js'

export const BUCKET_BUSY_MESSAGE = '有人正在嘗試這個帳號的密碼。請先用登入過的裝置。這台電腦一定要登入時，請通知維護者'
export const RATE_LIMITED_MESSAGE = '目前登入的請求很多，請過幾秒再試。登入過的裝置不受影響'

export const LOGIN_RESULT_KINDS = Object.freeze([
  'success', 'invalid_input', 'invalid_response', 'login_failed', 'bucket_busy', 'rate_limited',
  'relay_pass_required', 'unreachable', 'server_error', 'bad_envelope', 'storage_error',
])

const LOGIN_PATH = '/api/v2/auth/login'
const SESSION_PATH = '/api/v2/auth/session'
const PIN_PATH = '/api/v2/auth/pin'
const LOGOUT_PATH = '/api/v2/auth/logout'
const LOGIN_BODY_LIMIT = 4 * 1024
const TOKEN_PATTERN = /^[0-9a-f]{64}$/
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const HTTP_ERROR_CODES = new Map([
  [400, 'BAD_ENVELOPE'], [403, 'ORIGIN_FORBIDDEN'], [500, 'INTERNAL_ERROR'], [503, 'SERVER_BUSY'],
])
const encoder = new TextEncoder()

function isTokenOrMarker(value) {
  return typeof value === 'string' && value.length === 64 && TOKEN_PATTERN.test(value)
}

function isTimestamp(value) {
  return typeof value === 'string' && ISO_TIMESTAMP.test(value) && Number.isFinite(Date.parse(value))
}

function isSessionBody(body) {
  return typeof body?.teacher?.id === 'string' && body.teacher.id.length > 0 &&
    typeof body.teacher.name === 'string' && isTimestamp(body.expires_at) && isTimestamp(body.server_time)
}

async function sendAuthRequest(transport, request) {
  let response
  try {
    response = await transport.send(request)
  } catch {
    return { kind: 'unreachable' }
  }
  if (response.kind === 'http') {
    try {
      return { kind: 'http', via: response.via, status: response.status, body: JSON.parse(response.bodyText) }
    } catch {
      return { kind: 'invalid_response' }
    }
  }
  if (response.kind === 'lost') return { kind: 'unreachable' }
  return response
}

function authFailure({ kind, status, code, body }) {
  if (kind === 'unreachable' || kind === 'invalid_response') return { kind }
  if (kind === 'gas_error') {
    if (code === 'UPSTREAM_UNREACHABLE') return { kind: 'unreachable' }
    if (code === 'RELAY_FORBIDDEN') return { kind: 'relay_pass_required' }
    if (code === 'BAD_ENVELOPE') return { kind: 'bad_envelope', code }
    if (code === 'ROUTE_NOT_ALLOWED') return { kind: 'server_error', code }
  }
  const expectedCode = HTTP_ERROR_CODES.get(status)
  if (kind === 'http' && expectedCode && expectedCode === body?.error?.code) {
    return { kind: status === 400 ? 'bad_envelope' : 'server_error', code: body.error.code }
  }
  return { kind: 'invalid_response' }
}

function rateLimitResult({ retry_after, reason }, forLogin) {
  if (!Number.isInteger(retry_after) || retry_after < 0) return { kind: 'invalid_response' }
  if (forLogin && reason === 'bucket_busy') return { kind: 'bucket_busy', message: BUCKET_BUSY_MESSAGE, retry_after }
  if (reason !== undefined) return { kind: 'invalid_response' }
  if (forLogin) return { kind: 'rate_limited', message: RATE_LIMITED_MESSAGE, retry_after }
  return { kind: 'rate_limited', retry_after }
}

function announcePinChange({ accountId, previousAccountId }) {
  globalThis.window?.dispatchEvent(new CustomEvent('ppt-teacher-pin', { detail: { accountId, previousAccountId } }))
}

export async function login({ db, transport, clock }, { name, passcode }, { expectedLogin, signal, commitModeExit } = {}) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 50 ||
      typeof passcode !== 'string' || passcode.length === 0) return { kind: 'invalid_input' }

  const markerKey = 'device_marker:' + name
  let marker
  try {
    marker = await getDeviceSetting(db, markerKey)
  } catch {
    return { kind: 'storage_error' }
  }
  const requestBody = { name, passcode }
  if (isTokenOrMarker(marker)) requestBody.device_marker = marker
  const bodyText = JSON.stringify(requestBody)
  if (encoder.encode(bodyText).length > LOGIN_BODY_LIMIT) return { kind: 'invalid_input' }

  if (signal?.aborted) return { kind: 'stale_session' }
  const sentAt = clock.now()
  const response = await sendAuthRequest(transport, { path: LOGIN_PATH, bodyText })
  if (response.kind !== 'http') return authFailure(response)

  const { body, status, via } = response
  if (status === 401 && body?.error?.code === 'LOGIN_FAILED') return { kind: 'login_failed' }
  if (status === 429 && body?.error?.code === 'RATE_LIMITED') return rateLimitResult(body.error, true)
  if (status !== 200) return authFailure(response)
  if (!isSessionBody(body) || !isTokenOrMarker(body.token) || !isTokenOrMarker(body.device_marker)) {
    return { kind: 'invalid_response' }
  }

  if (expectedLogin && body.teacher.id !== expectedLogin.accountId) return { kind: 'account_mismatch' }

  const loggedInAt = clock.now()
  const record = {
    accountId: body.teacher.id,
    teacherName: body.teacher.name,
    token: body.token,
    expiresAt: body.expires_at,
    loginVia: via,
    firstRelayedAt: via === 'gas' ? sentAt : null,
    requiresLogin: false,
    loggedInAt,
  }
  const stores = ['localLogin', 'deviceSettings', 'accountSettings']
  if (commitModeExit) stores.push('classState')
  try {
    const result = await runStorageTransaction(db, stores, 'readwrite', async tx => {
      const previous = await getLocalLoginInTransaction(tx)
      if (signal?.aborted || (expectedLogin !== undefined && !sameLogin(previous, expectedLogin))) return null
      if (commitModeExit && !await commitModeExit(tx, previous, signal)) return null
      signal?.throwIfAborted()
      if (expectedLogin === null) record.workspaceId = globalThis.crypto.randomUUID()
      else if (expectedLogin?.workspaceId) record.workspaceId = expectedLogin.workspaceId
      const pin = parsePin(body)
      if (pin?.status === 'set') {
        const permission = pinPermission(record, globalThis.crypto.randomUUID(), pin.salt)
        await saveDeviceSettingInTransaction(tx, PIN_PERMISSION, permission)
      } else {
        await deleteDeviceSettingInTransaction(tx, PIN_PERMISSION)
      }
      await saveLocalLoginInTransaction(tx, record)
      signal?.throwIfAborted()
      await saveDeviceSettingInTransaction(tx, markerKey, body.device_marker)
      if (pin) await saveAccountSettingInTransaction(tx, record.accountId, PIN_SETTING, pin)
      signal?.throwIfAborted()
      return { previousAccountId: previous?.accountId }
    }, commitModeExit ? { signal } : undefined)
    if (!result) return { kind: 'stale_session' }
    announcePinChange({ accountId: record.accountId, ...result })
  } catch {
    return { kind: signal?.aborted ? 'stale_session' : 'storage_error' }
  }
  return { kind: 'success', accountId: record.accountId, teacherName: record.teacherName }
}

async function updateMatchingLogin(db, token, update, pin, expected, scope) {
  const stores = ['localLogin']
  if (pin) stores.push('accountSettings')
  if (scope?.classId) stores.push('classState')
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    const current = await getLocalLoginInTransaction(tx)
    if (!current || current.token !== token || (expected && !sameLogin(current, expected))) return false
    if (scope?.classId && !await isCurrentClassInTransaction(tx, scope)) return false
    const patch = update(current)
    if (patch) await saveLocalLoginInTransaction(tx, { ...current, ...patch })
    if (pin) await saveAccountSettingInTransaction(tx, current.accountId, PIN_SETTING, pin)
    return true
  })
}

export function markSessionRequiresLogin({ db }, token, expected, scope) {
  if (!isTokenOrMarker(token)) return Promise.resolve(false)
  return updateMatchingLogin(db, token, current => current.requiresLogin ? null : { requiresLogin: true }, null, expected, scope)
}

export async function querySession({ db, transport, clock }, { expected, scope } = {}) {
  let current
  try {
    current = await getLocalLogin(db)
  } catch {
    return { kind: 'storage_error' }
  }
  if (!isTokenOrMarker(current?.token)) return { kind: 'no_login' }
  if (expected && !sameLogin(current, expected)) return { kind: 'stale_session' }

  const { token, accountId } = current
  const response = await sendAuthRequest(transport, { path: SESSION_PATH, token, bodyText: '{}' })
  const { kind, status, body } = response
  const backendCode = body?.error?.code
  const authCode = kind === 'gas_error' ? response.code : status === 401 ? backendCode : undefined
  try {
    if (authCode === 'AUTH_REQUIRED' || authCode === 'AUTH_EXPIRED') {
      const applied = await markSessionRequiresLogin({ db }, token, current, scope)
      return applied ? { kind: 'requires_login', code: authCode } : { kind: 'stale_session' }
    }
    if (status === 429 && backendCode === 'RATE_LIMITED') return rateLimitResult(body.error, false)
    if (status !== 200) return authFailure(response)
    if (!isSessionBody(body) || body.teacher.id !== accountId) return { kind: 'invalid_response' }

    const pin = parsePin(body)
    const applied = await updateMatchingLogin(db, token, () => ({
      expiresAt: body.expires_at, requiresLogin: false,
    }), pin, current, scope)
    if (applied && pin) announcePinChange({ accountId })
    return applied ? { kind: 'success', checkedAt: clock.now() } : { kind: 'stale_session' }
  } catch {
    return { kind: 'storage_error' }
  }
}

export async function updateTeacherPin({ db, transport }, accountId, verifier, passcode, expected) {
  try {
    const current = await getLocalLogin(db)
    if (current?.accountId !== accountId || !isTokenOrMarker(current.token)) return { kind: 'no_login' }
    if (expected && !sameLogin(current, expected)) return { kind: 'stale_session' }
    const marker = await getDeviceSetting(db, 'device_marker:' + current.teacherName)
    const input = verifier ?? { verify_password: true }
    const bodyText = JSON.stringify({ ...input, passcode, device_marker: isTokenOrMarker(marker) ? marker : undefined })
    const response = await sendAuthRequest(transport, { path: PIN_PATH, token: current.token, bodyText })
    const { body, status } = response
    if (status === 401 && body?.error?.code === 'LOGIN_FAILED') return { kind: 'login_failed' }
    if (status !== 200) return authFailure(response)
    if (!verifier) {
      if (!sameLogin(await getLocalLogin(db), current)) return { kind: 'stale_session' }
      return { kind: body?.verified === true ? 'success' : 'invalid_response' }
    }
    const pin = parsePin(body)
    if (pin?.status !== 'set' || pin.hash !== verifier.hash || pin.salt !== verifier.salt) return { kind: 'invalid_response' }
    const applied = await updateMatchingLogin(db, current.token, () => null, pin, current)
    return applied ? { kind: 'success', pin } : { kind: 'stale_session' }
  } catch {
    return { kind: 'storage_error' }
  }
}

export async function logout({ db, transport }, { expected, onCommitted } = {}) {
  const original = expected ?? await getLocalLogin(db)
  const stores = ['localLogin', 'deviceSettings', ...CLASS_DATA_STORES]
  const current = await runStorageTransaction(db, stores, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (!login || !sameLogin(login, original)) return null
    if (await countUnfinishedClassData(tx, { all: true }) === 0) await clearDeviceClassDataInTransaction(tx)
    const mode = await getDeviceSettingInTransaction(tx, modeKey)
    if (mode?.accountId === login.accountId) await deleteDeviceSettingInTransaction(tx, modeKey)
    await deleteDeviceSettingInTransaction(tx, PIN_PERMISSION)
    await deleteLocalLoginInTransaction(tx)
    return login
  })
  if (!current) return false
  onCommitted?.(current)
  if (transport && isTokenOrMarker(current.token)) {
    await sendAuthRequest(transport, { path: LOGOUT_PATH, token: current.token, bodyText: '{}' })
  }
  return true
}

const RELAY_SESSION_MS = 24 * 60 * 60 * 1000
const NOT_SENT = new Set(['invalid_path', 'invalid_request', 'invalid_url', 'relay_pass_failed'])

export function trackRelaySession({ db, transport, clock }) {
  return {
    getRememberedRoute: transport.getRememberedRoute,
    async send(request, expected, options) {
      const { token } = request
      // 連線介面只回報走過哪條路，用請求起始時間作為本機提早提醒的依據。
      const sentAt = token ? clock.now() : null
      const result = options ? await transport.send(request, options) : await transport.send(request)
      if (token && (result.via === 'gas' || result.attemptedGas) &&
          !(result.kind === 'lost' && NOT_SENT.has(result.reason))) {
        try {
          await updateMatchingLogin(db, token, current =>
            current.firstRelayedAt == null ? { firstRelayedAt: sentAt } : null, null, expected, request.classScope,
          )
        } catch {
          // 儲存失敗時仍交回原連線結果，伺服器會判定權杖效期。
        }
      }
      return result
    },
  }
}

export function getLocalSessionState(record, now) {
  if (!record) return 'no_login'
  if (record.requiresLogin || !isTimestamp(record.expiresAt)) return 'expired'
  const expiresAt = Date.parse(record.expiresAt)
  const relayExpiresAt = record.firstRelayedAt == null ? Infinity : record.firstRelayedAt + RELAY_SESSION_MS
  return now >= Math.min(expiresAt, relayExpiresAt) ? 'expired' : 'valid'
}

export function createIndexedDbRelayPassStore({ db }) {
  const key = 'relay_pass'
  return {
    read: async () => (await getDeviceSetting(db, key)) ?? null,
    write: value => saveDeviceSetting(db, key, value),
  }
}
