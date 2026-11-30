import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { querySession, updateTeacherPin } from '../session/session.js'
import {
  getAccountSetting, getLocalLogin, saveAccountSetting,
} from '../storage/queue-storage.js'
import { createPinVerifier, PIN_FAILURES, pinState, readPin, savePin, verifyPin } from './pin-data.js'

const sessionKey = 'ppt-teacher-pin-unlocked'
const lockPrefix = 'ppt-teacher-pin-lock:'
const maxAttempts = 5
const cooldown = 30_000
const emptyAttempts = { failedAttempts: 0, lockedUntil: 0 }
const listeners = new Set()
const lockedListeners = new Set()
const demoAccounts = new Set()
let permission
let snapshot = 'unknown'
let currentAccount
let currentScope
let refreshVersion = 0
let verifier
let pendingSession

function storage(name, callback) {
  try {
    return callback(globalThis.window?.[name])
  } catch {
    return undefined
  }
}

function getEpoch(accountId) {
  return storage('localStorage', store => store?.getItem(lockPrefix + accountId)) ?? ''
}

function restorePermission() {
  // 重新整理沿用分頁授權，另開分頁即使瀏覽器複製 sessionStorage 也要重新驗證。
  const navigation = globalThis.performance?.getEntriesByType('navigation')[0]?.type
  if (navigation && navigation !== 'reload') {
    storage('sessionStorage', store => store?.removeItem(sessionKey))
    return null
  }
  return storage('sessionStorage', store => JSON.parse(store?.getItem(sessionKey) ?? 'null'))
}
permission = restorePermission()

function sameScope(left, right) {
  return Boolean(left && right && left.accountId === right.accountId && left.classId === right.classId)
}

function isUnlocked(scope, pin) {
  return sameScope(scope, permission) && permission.salt === pin?.salt &&
    permission.epoch === getEpoch(scope.accountId)
}

function setPermission(next) {
  permission = next
  storage('sessionStorage', store => {
    if (next) store?.setItem(sessionKey, JSON.stringify(next))
    else store?.removeItem(sessionKey)
  })
}

function publish(next) {
  if (next === snapshot) return
  snapshot = next
  for (const listener of listeners) listener()
}

function notifyLocked(accountId) {
  for (const listener of lockedListeners) listener(accountId)
}

function clearPermission(accountId, broadcast = false) {
  if (broadcast) {
    storage('localStorage', store => store?.setItem(lockPrefix + accountId, globalThis.crypto.randomUUID()))
  }
  if (permission?.accountId === accountId) setPermission(null)
  if (currentAccount === accountId) {
    publish(pinState(verifier))
    notifyLocked(accountId)
  }
}

function unlock(scope, pin) {
  const { accountId, classId } = scope
  setPermission({ accountId, classId, salt: pin.salt, epoch: getEpoch(accountId) })
  if (sameScope(currentScope, scope)) publish('unlocked')
}

async function refresh() {
  const { login, scope, db } = appStore.getState()
  const accountId = login?.accountId
  if (currentAccount && accountId !== currentAccount) clearPermission(currentAccount)
  if (permission && accountId && accountId !== permission.accountId) setPermission(null)
  if (currentScope && !sameScope(currentScope, scope) && !sameScope(permission, scope)) {
    clearPermission(currentScope.accountId)
  }
  if (currentAccount !== accountId || !sameScope(currentScope, scope)) {
    verifier = null
    publish('unknown')
  }
  currentAccount = accountId
  currentScope = scope
  const version = ++refreshVersion
  if (!db || !scope || scope.accountId !== accountId) return
  const pin = await readPin(db, accountId).catch(() => null)
  if (version !== refreshVersion) return
  const previous = snapshot
  verifier = pin
  publish(pinState(pin, isUnlocked(scope, pin)))
  if ((previous === 'unlocked' || previous === 'unset') && snapshot !== previous && snapshot !== 'unlocked') {
    notifyLocked(accountId)
  }
}

let previousInput = []
appStore.subscribe(() => {
  const { db, login, scope, dataVersion } = appStore.getState()
  const next = [db, login?.accountId, scope, dataVersion]
  if (next.every((value, index) => value === previousInput[index])) return
  previousInput = next
  void refresh()
})

globalThis.window?.addEventListener('storage', event => {
  if (event.key !== lockPrefix + currentAccount) return
  // 設定 PIN 的分頁會先發新鎖代號再解鎖，延遲消息不能撤掉新授權。
  if (!permission || permission.epoch !== getEpoch(currentAccount)) clearPermission(currentAccount)
  void refresh()
})

globalThis.window?.addEventListener('ppt-teacher-pin', ({ detail }) => {
  if (detail.previousAccountId && detail.previousAccountId !== detail.accountId) {
    clearPermission(detail.previousAccountId, true)
  }
  appStore.notifyDataChanged()
})

export const pinGate = {
  getState: () => snapshot,
  subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  subscribeLocked(listener) {
    lockedListeners.add(listener)
    return () => lockedListeners.delete(listener)
  },
  lock() {
    if (currentAccount) clearPermission(currentAccount, true)
  },
}

export function enableDemoPin(accountId) {
  demoAccounts.add(accountId)
}

async function isCurrentAccount(db, accountId) {
  return (await getLocalLogin(db))?.accountId === accountId
}

async function syncMissingPin(db, accountId) {
  const runtime = getSyncRuntime()
  const transport = runtime?.getTransport()
  if (!transport || demoAccounts.has(accountId) || !await isCurrentAccount(db, accountId)) return
  if (pendingSession?.accountId === accountId) return pendingSession.result
  const request = { accountId, result: querySession({ db, transport, clock: { now: Date.now } }) }
  pendingSession = request
  await request.result
  if (pendingSession === request) pendingSession = null
}

export async function readPinAccess(db, scope, { sync = false } = {}) {
  if (!db || !scope || !await isCurrentAccount(db, scope.accountId)) return { state: 'unknown' }
  let pin = await readPin(db, scope.accountId)
  if (!pin && sync) {
    await syncMissingPin(db, scope.accountId)
    if (!await isCurrentAccount(db, scope.accountId)) return { state: 'unknown' }
    pin = await readPin(db, scope.accountId)
  }
  return { state: pinState(pin, isUnlocked(scope, pin)), pin }
}

export function leavePinClass(scope) {
  if (scope && sameScope(permission, scope)) clearPermission(scope.accountId)
}

export async function readAttempts(db, accountId) {
  return (await getAccountSetting(db, accountId, PIN_FAILURES)) ?? emptyAttempts
}

export function tryPin(db, scope, digits, stillOpen) {
  const { accountId } = scope
  const check = async () => {
    const { pin } = await readPinAccess(db, scope)
    if (pin?.status !== 'set' || !stillOpen()) return { kind: 'expired' }
    const epoch = getEpoch(accountId)
    const { failedAttempts, lockedUntil } = await readAttempts(db, accountId)
    if (lockedUntil > Date.now()) return { kind: 'wrong', lockedUntil }
    const count = (lockedUntil ? 0 : failedAttempts) + 1
    const next = { failedAttempts: count, lockedUntil: count >= maxAttempts ? Date.now() + cooldown : 0 }
    await saveAccountSetting(db, accountId, PIN_FAILURES, next)
    const verified = await verifyPin(digits, pin)
    const current = await readPinAccess(db, scope)
    if (current.pin?.salt !== pin.salt || epoch !== getEpoch(accountId) || !stillOpen()) return { kind: 'expired' }
    if (!verified) return { kind: 'wrong', lockedUntil: next.lockedUntil }
    await saveAccountSetting(db, accountId, PIN_FAILURES, emptyAttempts)
    if (epoch !== getEpoch(accountId) || !stillOpen()) return { kind: 'expired' }
    unlock(scope, pin)
    return { kind: 'success' }
  }
  if (globalThis.navigator?.locks) return navigator.locks.request('ppt-teacher-pin-verify:' + accountId, check)
  return check()
}

export async function verifyPinResetPassword(db, { accountId }, passcode) {
  if (!await isCurrentAccount(db, accountId)) return { kind: 'expired' }
  if (demoAccounts.has(accountId)) return { kind: passcode === 'demo' ? 'success' : 'login_failed' }
  return updateTeacherPin({ db, transport: getSyncRuntime()?.getTransport() }, accountId, null, passcode)
}

export async function storeTeacherPin(db, scope, digits, passcode, stillOpen) {
  const { accountId } = scope
  if (!stillOpen() || !await isCurrentAccount(db, accountId)) return { kind: 'expired' }
  const epoch = getEpoch(accountId)
  const input = await createPinVerifier(digits)
  if (!stillOpen() || epoch !== getEpoch(accountId)) return { kind: 'expired' }
  const result = demoAccounts.has(accountId)
    ? await storeDemoPin(db, accountId, input, passcode)
    : await updateTeacherPin({ db, transport: getSyncRuntime()?.getTransport() }, accountId, input, passcode)
  if (result.kind !== 'success') return result

  const canUnlock = stillOpen() && epoch === getEpoch(accountId) && await isCurrentAccount(db, accountId)
  await saveAccountSetting(db, accountId, PIN_FAILURES, emptyAttempts)
  storage('localStorage', store => store?.setItem(lockPrefix + accountId, globalThis.crypto.randomUUID()))
  if (canUnlock && stillOpen()) unlock(scope, result.pin)
  else clearPermission(accountId)
  await refresh()
  return result
}

async function storeDemoPin(db, accountId, input, passcode) {
  const current = await readPin(db, accountId)
  if (current?.status === 'set' && passcode !== 'demo') return { kind: 'login_failed' }
  const pin = { status: 'set', ...input }
  await savePin(db, accountId, pin)
  return { kind: 'success', pin }
}
