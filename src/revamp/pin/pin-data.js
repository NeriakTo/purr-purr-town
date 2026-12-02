import { getAccountSetting, saveAccountSetting } from '../storage/queue-storage.js'
import { PIN_ITERATIONS, validPinVerifier } from '../../../server/v2/auth/pin-format.js'

export const PIN_SETTING = 'teacherPin'
export const PIN_FAILURES = 'teacherPinFailures'
export const PIN_PERMISSION = 'teacherPinPermission'
export const UNSET_PIN = Object.freeze({ status: 'unset' })

export function parsePin({ pin } = {}) {
  if (pin?.status === 'unset') return UNSET_PIN
  if (pin?.status !== 'set' || !validPinVerifier(pin)) return null
  const { salt, hash, iterations } = pin
  return { status: 'set', salt, hash, iterations }
}

export function pinPermission(login, epoch, salt) {
  const { accountId, workspaceId, loggedInAt } = login
  return { accountId, workspaceId, loggedInAt: workspaceId ? undefined : loggedInAt, epoch, salt }
}

export function pinPermissionMatches(permission, login) {
  return permission?.accountId === login.accountId && permission.workspaceId === login.workspaceId &&
    (login.workspaceId || permission.loggedInAt === login.loggedInAt)
}

export function pinState(verifier, unlocked = false) {
  if (!verifier) return 'unknown'
  if (verifier.status === 'unset') return 'unset'
  return unlocked ? 'unlocked' : 'locked'
}

export async function readPin(db, accountId) {
  return parsePin({ pin: await getAccountSetting(db, accountId, PIN_SETTING) })
}

export const savePin = (db, accountId, pin) => saveAccountSetting(db, accountId, PIN_SETTING, pin)

function toHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

async function derivePin(digits, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(digits), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: PIN_ITERATIONS, salt,
  }, key, 256)
  return toHex(new Uint8Array(bits))
}

export async function createPinVerifier(digits) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return { salt: toHex(salt), hash: await derivePin(digits, salt), iterations: PIN_ITERATIONS }
}

export async function verifyPin(digits, verifier) {
  const salt = Uint8Array.from(verifier.salt.match(/../g), byte => Number.parseInt(byte, 16))
  return await derivePin(digits, salt) === verifier.hash
}
