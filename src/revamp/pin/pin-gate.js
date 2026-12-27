import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { sameWorkspace } from '../session/login-identity.js'
import { querySession, sameLogin, updateTeacherPin } from '../session/session.js'
import {
  getAccountSetting, getAccountSettingInTransaction, getDeviceSettingInTransaction, getLocalLogin, getLocalLoginInTransaction,
  runStorageTransaction, saveAccountSettingInTransaction, saveDeviceSettingInTransaction,
} from '../storage/queue-storage.js'
import { createPinVerifier, parsePin, PIN_FAILURES, PIN_PERMISSION, PIN_SETTING, pinPermission, pinPermissionMatches,
  pinState, verifyPin } from './pin-data.js'

export const PIN_ALREADY_SET = '這個帳號已在別台裝置設過老師密碼，請關閉後再試一次。'

const maxAttempts = 5
const cooldown = 30_000
const emptyAttempts = { failedAttempts: 0, lockedUntil: 0 }
const stores = ['localLogin', 'accountSettings', 'deviceSettings']
const listeners = new Set()
const lockedListeners = new Set()
const demoAccounts = new Set()
let snapshot = 'unknown'
let currentLogin
let refreshVersion = 0
let pendingSession

async function readAccess(tx, accountId) {
  const login = await getLocalLoginInTransaction(tx)
  if (login?.accountId !== accountId || !login) return { state: 'unknown' }
  const pin = parsePin({ pin: await getAccountSettingInTransaction(tx, accountId, PIN_SETTING) })
  const stored = await getDeviceSettingInTransaction(tx, PIN_PERMISSION)
  const permission = pinPermissionMatches(stored, login) ? stored : undefined
  const unlocked = Boolean(pin?.salt && permission?.epoch && permission.salt === pin.salt)
  return { state: pinState(pin, unlocked), pin, login, epoch: permission?.epoch }
}

function publish(next) {
  if (next === snapshot) return
  snapshot = next
  for (const listener of listeners) listener()
}

function notifyLocked(accountId) {
  for (const listener of lockedListeners) listener(accountId)
}

async function refresh() {
  const { db, login: expected } = appStore.getState()
  const version = ++refreshVersion
  if (!db || !expected) {
    if (currentLogin) notifyLocked(currentLogin.accountId)
    currentLogin = null
    publish('unknown')
    return
  }
  const access = await runStorageTransaction(db, stores, 'readonly', tx =>
    readAccess(tx, expected.accountId)).catch(() => ({ state: 'unknown' }))
  if (version !== refreshVersion) return
  const previous = snapshot
  if (currentLogin && (!sameWorkspace(currentLogin, access.login) ||
      ((previous === 'unlocked' || previous === 'unset') && ['locked', 'unknown'].includes(access.state)))) {
    notifyLocked(currentLogin.accountId)
  }
  currentLogin = access.login
  publish(access.state)
}

let previousInput = []
appStore.subscribe(() => {
  const { db, login, dataVersion } = appStore.getState()
  const next = [db, login, dataVersion]
  if (next.every((value, index) => value === previousInput[index])) return
  previousInput = next
  void refresh()
})

globalThis.window?.addEventListener('ppt-teacher-pin', () => appStore.notifyDataChanged())

function writeGrant(tx, login, pin, epoch) {
  return saveDeviceSettingInTransaction(tx, PIN_PERMISSION, pinPermission(login, epoch, pin?.salt))
}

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
  async lock() {
    const { db, login: expected } = appStore.getState()
    if (!db || !expected) return
    const changed = await runStorageTransaction(db, stores, 'readwrite', async tx => {
      const { pin, login, state } = await readAccess(tx, expected.accountId)
      if (!sameLogin(login, expected) || state !== 'unlocked' || pin?.status !== 'set') return false
      await writeGrant(tx, login, null, globalThis.crypto.randomUUID())
      return true
    }).catch(() => false)
    if (changed) appStore.notifyDataChanged()
  },
}

export function enableDemoPin(accountId) {
  demoAccounts.add(accountId)
}

async function syncMissingPin(db, accountId, expected) {
  const transport = getSyncRuntime()?.getTransport()
  if (!transport || demoAccounts.has(accountId) || !sameLogin(await getLocalLogin(db), expected)) return
  if (sameLogin(pendingSession?.login, expected)) return pendingSession?.result
  const request = { login: expected, result: querySession({ db, transport, clock: { now: Date.now } }, { expected }) }
  pendingSession = request
  try {
    await request.result
  } finally {
    if (pendingSession === request) pendingSession = null
  }
}

export async function readPinAccess(db, scope, { sync = false } = {}) {
  if (!db || !scope) return { state: 'unknown' }
  const read = () => runStorageTransaction(db, stores, 'readonly', tx => readAccess(tx, scope.accountId))
  const access = await read()
  if (!access.login || (scope.login && !sameWorkspace(scope.login, access.login))) return { state: 'unknown' }
  if (access.pin?.status === 'set' || !sync) return access
  await syncMissingPin(db, scope.accountId, access.login)
  const checked = await read()
  return sameLogin(checked.login, access.login) ? checked : { state: 'unknown' }
}

export async function readAttempts(db, accountId) {
  return (await getAccountSetting(db, accountId, PIN_FAILURES)) ?? emptyAttempts
}

export function tryPin(db, scope, digits, stillOpen) {
  const { accountId } = scope
  const check = async () => {
    const { pin, login: expected, epoch } = await readPinAccess(db, scope)
    if (pin?.status !== 'set' || !stillOpen()) return { kind: 'expired' }
    const verified = await verifyPin(digits, pin)
    const result = await runStorageTransaction(db, stores, 'readwrite', async tx => {
      const current = await readAccess(tx, accountId)
      if (!sameLogin(current.login, expected) || current.pin?.salt !== pin.salt ||
          epoch !== current.epoch || !stillOpen()) return { kind: 'expired' }
      const { failedAttempts, lockedUntil } = (await getAccountSettingInTransaction(tx, accountId, PIN_FAILURES)) ?? emptyAttempts
      if (lockedUntil > Date.now()) return { kind: 'wrong', lockedUntil }
      if (verified) {
        await saveAccountSettingInTransaction(tx, accountId, PIN_FAILURES, emptyAttempts)
        await writeGrant(tx, current.login, pin, epoch ?? globalThis.crypto.randomUUID())
        return { kind: 'success' }
      }
      const count = (lockedUntil ? 0 : failedAttempts) + 1
      const until = count >= maxAttempts ? Date.now() + cooldown : 0
      await saveAccountSettingInTransaction(tx, accountId, PIN_FAILURES, { failedAttempts: count, lockedUntil: until })
      return { kind: 'wrong', lockedUntil: until }
    })
    if (result.kind === 'success') appStore.notifyDataChanged()
    return result
  }
  if (globalThis.navigator?.locks) return navigator.locks.request('ppt-teacher-pin-verify:' + accountId, check)
  return check()
}

export async function verifyPinResetPassword(db, scope, passcode) {
  const { login } = await readPinAccess(db, scope)
  if (!login) return { kind: 'expired' }
  if (demoAccounts.has(scope.accountId)) return { kind: passcode === 'demo' ? 'success' : 'login_failed' }
  return updateTeacherPin({ db, transport: getSyncRuntime()?.getTransport() }, scope.accountId, null, passcode, login)
}

export async function storeTeacherPin(db, scope, digits, passcode, stillOpen) {
  const { accountId } = scope
  const { login: expected, pin: previousPin, epoch: expectedEpoch } = await readPinAccess(db, scope)
  if (!expected || !stillOpen()) return { kind: 'expired' }
  const input = await createPinVerifier(digits)
  if (!stillOpen()) return { kind: 'expired' }
  const demo = demoAccounts.has(accountId)
  if (demo && previousPin?.status === 'set' && passcode !== 'demo') return { kind: 'login_failed' }
  const result = demo ? { kind: 'success', pin: { status: 'set', ...input } }
    : await updateTeacherPin({ db, transport: getSyncRuntime()?.getTransport() }, accountId, input, passcode, expected)
  if (result.kind === 'login_failed' && previousPin?.status === 'unset' && passcode === undefined) {
    await syncMissingPin(db, accountId, expected)
    return { kind: 'already_set' }
  }
  if (result.kind !== 'success') return result
  const applied = await runStorageTransaction(db, stores, 'readwrite', async tx => {
    const { login, pin, epoch } = await readAccess(tx, accountId)
    if (!sameLogin(login, expected) || epoch !== expectedEpoch || !stillOpen() ||
        pin?.salt !== (demo ? previousPin?.salt : input.salt)) return false
    if (demo) await saveAccountSettingInTransaction(tx, accountId, PIN_SETTING, result.pin)
    await saveAccountSettingInTransaction(tx, accountId, PIN_FAILURES, emptyAttempts)
    await writeGrant(tx, login, result.pin, globalThis.crypto.randomUUID())
    return true
  })
  if (applied || !demo) appStore.notifyDataChanged()
  return applied ? result : { kind: 'expired' }
}
