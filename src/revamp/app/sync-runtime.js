import { applyReceiptInTransaction, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { createTransport } from '../net/transport.js'
import { describeTargets } from '../ops/index.js'
import { createReadCoordinator } from '../read/read-coordinator.js'
import { notify } from '../sender/request-effects.js'
import { createSender } from '../sender/sender.js'
import { createIndexedDbRelayPassStore, markSessionRequiresLogin, trackRelaySession } from '../session/session.js'

const receiptApplier = Object.freeze({
  stores: RECEIPT_APPLY_STORES,
  applyReceipt: applyReceiptInTransaction,
  observeSubmitSequence: observeSubmitSequenceInTransaction,
})
const isToken = value => typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value)
const defaultReport = message => console.info(message)

function subscribeTo(listeners, listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function createSyncRuntime({ store, backendOrigin, gasUrl, fetch, locks, clock, randomUUID, report = defaultReport }) {
  const listeners = new Set()
  const settledListeners = new Set()
  const readListeners = new Set()
  const canSend = typeof locks?.request === 'function'
  let state = Object.freeze({ status: backendOrigin ? 'waiting_for_database' : 'not_configured', sender: null })
  let started = false
  let parts
  let status = state.status
  let active = false
  let stopping
  let pausedForLogout = false
  let previousLogin
  let previousScope

  function publish() {
    const sender = parts?.sender.getState() ?? null
    if (sender) {
      sender.classes.forEach(Object.freeze)
      Object.freeze(sender.classes)
      Object.freeze(sender)
    }
    const next = { status, sender }
    if (JSON.stringify(next) === JSON.stringify(state)) return
    state = Object.freeze(next)
    for (const listener of [...listeners]) notify(listener, state)
  }

  function assemble() {
    const { db, status: appStatus } = store.getState()
    if (!backendOrigin || appStatus !== 'ready') return null
    if (parts) return parts

    const relayPassStore = createIndexedDbRelayPassStore({ db })
    const trackedTransport = trackRelaySession({
      db, clock, transport: createTransport({ backendOrigin, gasUrl, fetch, relayPassStore, clock }),
    })
    const transport = Object.freeze({
      getRememberedRoute: trackedTransport.getRememberedRoute,
      // 假資料的權杖格式不合規。這裡也擋住登入紀錄剛切換、迴圈仍持鎖的請求。
      async send(request) {
        if (request.token != null && !isToken(request.token)) {
          return { kind: 'lost', via: 'direct', reason: 'invalid_request' }
        }
        return trackedTransport.send(request)
      },
    })
    const read = createReadCoordinator({
      db, transport, ...clock,
      onDataUpdated: store.notifyDataChanged,
      onStateChange(readState) {
        for (const listener of [...readListeners]) notify(listener, readState)
      },
    })
    function onReadNeeded(scope) {
      if (active && scope.accountId === previousLogin?.accountId) read.onReadNeeded(scope)
    }
    function onSettled(event) {
      const { accountId, classId, op_id, outcome } = event
      const result = Object.freeze({ accountId, classId, op_id, outcome })
      for (const listener of [...settledListeners]) notify(listener, result)
      store.notifyDataChanged()
    }
    async function markRequiresLogin(token) {
      const marked = await markSessionRequiresLogin({ db }, token)
      if (marked) store.notifyDataChanged()
      return marked
    }
    const requestContext = Object.freeze({ db, transport, clock, receiptApplier, markRequiresLogin, onReadNeeded, onSettled })
    const sender = createSender({
      ...requestContext, relayPassStore, locks,
      onStateChange() {
        publish()
        store.notifyDataChanged()
      },
    })
    parts = { sender, read, requestContext, relayPassStore }
    return parts
  }

  function stopWorkers() {
    if (!active) return stopping ?? Promise.resolve()
    active = false
    // 先設停止標記。兩個元件停下來時都可能同步通知訂閱者。
    const pending = Promise.resolve().then(() => Promise.all([parts.sender.stop(), parts.read.stop()]))
    stopping = pending.then(() => {
      stopping = undefined
      reconcile()
    })
    return stopping
  }

  function requestRead(scope) {
    if (!active || !scope || scope.accountId !== previousLogin?.accountId) return false
    parts.read.requestRead(scope)
    return true
  }

  function wake() {
    if (!active) return
    parts.sender.wake()
    parts.read.wake()
  }

  function reconcile() {
    const { status: appStatus, scope, login } = store.getState()
    const identityChanged = previousLogin?.accountId !== login?.accountId || previousLogin?.token !== login?.token
    const scopeChanged = previousScope?.accountId !== scope?.accountId || previousScope?.classId !== scope?.classId
    previousLogin = login
    previousScope = scope
    if (identityChanged) pausedForLogout = false

    if (!assemble()) {
      status = appStatus === 'error' ? 'database_error' : 'waiting_for_database'
    } else if (pausedForLogout) {
      status = 'stopped'
    } else if (!login || (login.token && !isToken(login.token))) {
      status = 'signed_out'
    } else {
      status = canSend ? 'running' : 'sender_unavailable'
      if (!stopping) {
        const entering = !active
        active = true
        if (entering) {
          parts.read.start()
          if (canSend) parts.sender.start()
        }
        const wasPaused = scope && parts.read.getState(scope).status === 'paused'
        if (identityChanged || (entering && wasPaused)) wake()
        // wake 已會重讀原先暫停的班級。
        if ((entering || scopeChanged || identityChanged) && !(wasPaused && (entering || identityChanged))) {
          requestRead(scope)
        }
      }
      publish()
      return
    }
    void stopWorkers()
    publish()
  }

  function start() {
    if (started) return
    started = true
    if (!backendOrigin) {
      report('未設定新版同步的後端位址')
      return
    }
    store.subscribe(reconcile)
    reconcile()
  }

  function stopAndWait() {
    if (active) {
      pausedForLogout = true
      status = 'stopped'
    }
    const done = stopWorkers()
    publish()
    return done
  }

  function getCancellationContext() {
    const { db } = store.getState()
    return db && { db, clock, wake: () => { if (active) parts.sender.wake() } }
  }

  function getAttentionContext() {
    const { db } = store.getState()
    return db && { db, clock, describeTargets }
  }

  async function saveRelayPass(pass) {
    const current = assemble()
    if (!current) return false
    try {
      await current.relayPassStore.write(pass)
    } catch {
      throw new Error('無法儲存轉送通行碼')
    }
    wake()
    return true
  }

  return Object.freeze({
    start, stopAndWait, wake, requestRead, saveRelayPass,
    getState: () => state,
    subscribe: listener => subscribeTo(listeners, listener),
    subscribeSettled: listener => subscribeTo(settledListeners, listener),
    subscribeReadState: listener => subscribeTo(readListeners, listener),
    getReadState: scope => parts?.read.getState(scope) ?? null,
    getTransport: () => assemble()?.requestContext.transport ?? null,
    getRequestContext: () => assemble()?.requestContext ?? null,
    getCancellationContext,
    getAttentionContext,
    operationOptions: Object.freeze({ randomUUID, now: clock.now, isConnectionReady: () => false }),
    retryPaused: (scope, opId) => parts?.sender.retryPaused(scope, opId) ?? Promise.resolve(false),
  })
}
