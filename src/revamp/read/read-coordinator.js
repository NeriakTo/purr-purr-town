import { withScopeLogin } from '../session/login-identity.js'
import { retryDelaySeconds } from '../queue/queue-rules.js'
import { createReadSync, notify } from './read-sync.js'

const MAX_TIMER_DELAY = 2147483647

function isTemporary(result) {
  return result.kind === 'unreachable' || result.kind === 'rate_limited' ||
    (result.kind === 'server_error' && ['SERVER_BUSY', 'INTERNAL_ERROR'].includes(result.code))
}

const waitsForWake = result => ['login_required', 'relay_pass_required', 'class_forbidden'].includes(result.kind)

export function createReadCoordinator({
  db, transport, now, setTimeout, clearTimeout, onStateChange, onDataUpdated, maxCursorPages, pollIntervalMs = 0,
}) {
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 0 || pollIntervalMs > MAX_TIMER_DELAY) {
    throw new RangeError('重讀間隔須為計時器可接受的非負整數毫秒')
  }
  const sync = createReadSync({ db, transport, now, maxCursorPages, onDataUpdated })
  const classes = new Map()
  let running = false
  let pollTimer

  const keyOf = ({ accountId, classId }) => JSON.stringify([accountId, classId])

  function getState(scope) {
    const entry = classes.get(keyOf(scope))
    return {
      accountId: scope.accountId,
      classId: scope.classId,
      ...(entry?.scope.clearGeneration && { clearGeneration: entry.scope.clearGeneration }),
      status: running ? entry?.status ?? 'idle' : 'stopped',
      pending: entry?.pending ?? false,
      retryAt: entry?.retryAt ?? null,
      result: entry?.result ? { ...entry.result } : null,
    }
  }

  function publish(entry) {
    notify(onStateChange, getState(entry.scope))
  }

  function scheduleRetry(entry) {
    const delay = Math.min(MAX_TIMER_DELAY, Math.max(0, entry.retryAt - now()))
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      if (!running) return
      if (now() < entry.retryAt) {
        scheduleRetry(entry)
        return
      }
      launch(entry)
      publish(entry)
    }, delay)
  }

  function launch(entry) {
    const fullClassStatus = entry.fullClassStatus
    const scope = fullClassStatus
      ? withScopeLogin({ ...entry.scope, fullClassStatus }, entry.scope.login) : entry.scope
    entry.fullClassStatus = false
    entry.pending = false
    entry.status = 'reading'
    entry.retryAt = null
    entry.controller = new AbortController()
    entry.task = sync.readClass(scope, { signal: entry.controller.signal }).then(result => {
      if (classes.get(keyOf(entry.scope)) !== entry) return
      entry.task = undefined
      entry.controller = undefined
      entry.result = result
      if (fullClassStatus && (isTemporary(result) || waitsForWake(result))) entry.fullClassStatus = true
      if (running && isTemporary(result)) {
        const delay = retryDelaySeconds(++entry.attempts, result.retryAfterSeconds)
        entry.status = 'backoff'
        entry.retryAt = now() + delay * 1000
        scheduleRetry(entry)
      } else {
        entry.attempts = 0
        entry.status = waitsForWake(result) ? 'paused' : 'idle'
        pump(entry)
      }
      publish(entry)
    })
  }

  function pump(entry) {
    if (running && entry.status === 'idle' && entry.pending) {
      launch(entry)
    }
  }

  function requestRead({ accountId, classId, clearGeneration, login, fullClassStatus }) {
    const scope = withScopeLogin({ accountId, classId, clearGeneration }, login)
    const key = keyOf(scope)
    let entry = classes.get(key)
    if (entry && (entry.scope.clearGeneration ?? 0) > (clearGeneration ?? 0)) return
    if (entry && (entry.scope.clearGeneration ?? 0) < (clearGeneration ?? 0)) {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.controller?.abort()
      entry = undefined
    }
    if (!entry) {
      entry = { scope, status: 'idle', pending: false, attempts: 0 }
      classes.set(key, entry)
    }
    if (fullClassStatus) entry.fullClassStatus = true
    if (entry.pending || entry.status === 'paused') return
    entry.pending = true
    pump(entry)
    publish(entry)
  }

  function wake(scope, login) {
    const entries = scope ? [classes.get(keyOf(scope))] : classes.values()
    for (const entry of entries) {
      if (entry?.status !== 'paused') continue
      if (login?.accountId === entry.scope.accountId) entry.scope = withScopeLogin({ ...entry.scope }, login)
      entry.status = 'idle'
      entry.pending = true
      pump(entry)
      publish(entry)
    }
  }

  function schedulePoll() {
    if (!pollIntervalMs) return
    pollTimer = setTimeout(() => {
      if (!running) return
      for (const entry of classes.values()) {
        if (entry.status === 'idle') requestRead(entry.scope)
      }
      schedulePoll()
    }, pollIntervalMs)
  }

  function start() {
    if (running) return
    running = true
    for (const entry of classes.values()) {
      pump(entry)
      publish(entry)
    }
    schedulePoll()
  }

  async function stop() {
    running = false
    if (pollTimer !== undefined) clearTimeout(pollTimer)
    pollTimer = undefined
    const active = []
    for (const entry of classes.values()) {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.timer = undefined
      entry.retryAt = null
      entry.attempts = 0
      entry.pending = false
      if (entry.status === 'backoff') entry.status = 'idle'
      if (entry.task) {
        entry.controller.abort()
        active.push(entry.task)
      }
      publish(entry)
    }
    await Promise.all(active)
  }

  function clear() {
    for (const entry of classes.values()) {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.controller?.abort()
    }
    classes.clear()
  }

  // 送出端的起點只是提示，實際起點由讀取請求重新取得。
  return { start, stop, clear, wake, requestRead, onReadNeeded: requestRead, getState }
}
