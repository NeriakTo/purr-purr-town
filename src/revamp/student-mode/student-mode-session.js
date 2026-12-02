import { classNotCreated } from '../data/class-write-policy.js'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { parsePin, PIN_SETTING, readPin, verifyPin } from '../pin/pin-data.js'
import { sameWorkspace } from '../session/login-identity.js'
import {
  CLASS_WRITE_STORES, getAccountSetting, getAccountSettingInTransaction, getClassStateInTransaction, getDeviceSettingInTransaction,
  getLocalLoginInTransaction, readClassWritePolicyInTransaction, isCurrentClassInTransaction, runStorageTransaction, saveAccountSettingInTransaction, saveDeviceSettingInTransaction,
} from '../storage/queue-storage.js'
import { sameScope } from './student-mode-model.js'
import { modeKey } from './mode-key.js'

export { modeKey } from './mode-key.js'
const attemptsKey = 'studentCheckinExitAttempts'
const modeStores = ['deviceSettings', 'localLogin', 'classState']
const pinStores = [...modeStores, 'accountSettings']
const emptyAttempts = { count: 0, until: 0 }
const cooldown = 10_000
export const STUDENT_STORAGE_ERROR = '打不開這台裝置上的資料，請關掉其他呼嚕嚕小鎮分頁後重新整理'

export function studentClassAvailable(state) {
  return !classNotCreated(state) && !state.accessDenied && state.listedOnServer !== false &&
    (state.listedOnServer === true || state.seenSeq > 0 || state.appliedSeq > 0)
}

async function mayView(tx, scope, login) {
  if (!scope || scope.accountId !== login?.accountId ||
      (scope.workspaceId && scope.workspaceId !== login.workspaceId) ||
      !await isCurrentClassInTransaction(tx, scope)) return false
  const state = await getClassStateInTransaction(tx, scope)
  if (state.accessDenied) return false
  if (classNotCreated(state)) return state.listedOnServer !== false || Boolean(state.classCreation?.payload && state.createOpId)
  return studentClassAvailable(state)
}

async function available(tx, scope, login) {
  return await mayView(tx, scope, login) && !(await readClassWritePolicyInTransaction(tx, scope)).code
}

export async function readMode(db) {
  return runStorageTransaction(db, modeStores, 'readonly', async tx => {
    const record = await getDeviceSettingInTransaction(tx, modeKey)
    if (!record) return { record: null, usable: false }
    const login = await getLocalLoginInTransaction(tx)
    const usable = record.status !== 'invalid' && await mayView(tx, record, login)
    return { record, usable }
  })
}

// 收到訊號的分頁要在同一儲存區重讀。交易還沒完成時，該讀取會等寫入或中止後才取資料。
async function writeMode(tx, value) {
  if (!getSyncRuntime()?.signalDataChange()) throw new Error(STUDENT_STORAGE_ERROR)
  await saveDeviceSettingInTransaction(tx, modeKey, value)
}

function samePin(current, expected) {
  return current?.status === 'set' && expected?.salt === current.salt &&
    expected.hash === current.hash && expected.iterations === current.iterations
}

async function currentPin(tx, { accountId }) {
  return parsePin({ pin: await getAccountSettingInTransaction(tx, accountId, PIN_SETTING) })
}

export async function startStudentMode(db, scope, expected, pin, signal) {
  const changed = await runStorageTransaction(db, [...new Set([...pinStores, ...CLASS_WRITE_STORES])], 'readwrite', async tx => {
    const record = await getDeviceSettingInTransaction(tx, modeKey)
    if (record?.status === 'active' || record?.id !== expected?.id) return false
    const login = await getLocalLoginInTransaction(tx)
    if ((scope.login && !sameWorkspace(scope.login, login)) || !await available(tx, scope, login) ||
        !samePin(await currentPin(tx, scope), pin) ||
        !sameScope(scope, appStore.getCurrentClass())) return false
    signal.throwIfAborted()
    await writeMode(tx, { ...scope, workspaceId: login.workspaceId, id: globalThis.crypto.randomUUID(), status: 'active' })
    return true
  }, { signal })
  if (changed) appStore.notifyDataChanged()
  return changed
}

export async function invalidateStudentMode(db, expected) {
  const invalidated = await runStorageTransaction(db, modeStores, 'readwrite', async tx => {
    const record = await getDeviceSettingInTransaction(tx, modeKey)
    if (record?.id !== expected.id || record.status !== 'active') return false
    await saveDeviceSettingInTransaction(tx, modeKey, { ...record, status: 'invalid' })
    return true
  })
  if (invalidated) appStore.notifyDataChanged()
}

export async function readExitAttempts(db, { accountId }) {
  return (await getAccountSetting(db, accountId, attemptsKey)) ?? emptyAttempts
}

async function currentMode(tx, expected, login) {
  const record = await getDeviceSettingInTransaction(tx, modeKey)
  if (record?.status !== 'active' || record.id !== expected.id || !sameScope(record, expected)) return null
  return await mayView(tx, record, login) ? record : null
}

async function finishExit(tx, record) {
  await writeMode(tx, { ...record, status: 'exited' })
  await saveAccountSettingInTransaction(tx, record.accountId, attemptsKey, emptyAttempts)
}

// Web Crypto 在交易外比對。提交時重新核對模式、PIN 版本及最新的冷卻截止時間。
export async function checkStudentExit(db, expected, digits, signal) {
  const { accountId } = expected
  const pin = await readPin(db, accountId)
  if (pin?.status !== 'set') return { kind: 'stale' }
  const verified = await verifyPin(digits, pin)
  const result = await runStorageTransaction(db, pinStores, 'readwrite', async tx => {
    const record = await currentMode(tx, expected, await getLocalLoginInTransaction(tx))
    if (!record || !samePin(await currentPin(tx, record), pin)) return { kind: 'stale' }
    const { count, until } = (await getAccountSettingInTransaction(tx, accountId, attemptsKey)) ?? emptyAttempts
    const now = Date.now()
    if (until > now) return { kind: 'cooldown', until }
    signal.throwIfAborted()
    if (verified) {
      await finishExit(tx, record)
      return { kind: 'success' }
    }
    const nextCount = (until ? 0 : count) + 1
    const nextUntil = nextCount >= 5 ? now + cooldown : 0
    if (!getSyncRuntime()?.signalDataChange()) throw new Error(STUDENT_STORAGE_ERROR)
    await saveAccountSettingInTransaction(tx, accountId, attemptsKey, { count: nextCount, until: nextUntil })
    return { kind: 'wrong', until: nextUntil }
  }, { signal })
  if (result.kind === 'success' || result.kind === 'wrong') appStore.notifyDataChanged()
  return result
}

export async function commitStudentAccountExit(tx, expected, login, signal) {
  const record = await currentMode(tx, expected, login)
  if (!record) return false
  signal.throwIfAborted()
  await finishExit(tx, record)
  return true
}
