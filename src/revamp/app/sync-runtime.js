import { applyReceiptInTransaction, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES } from '../data/confirmed-data.js'
import { createTransport } from '../net/transport.js'
import { describeTargets } from '../ops/index.js'
import { createReadCoordinator } from '../read/read-coordinator.js'
import { createReadSync } from '../read/read-sync.js'
import { notify } from '../sender/request-effects.js'
import { createSender } from '../sender/sender.js'
import { createIndexedDbRelayPassStore, markSessionRequiresLogin, querySession, trackRelaySession } from '../session/session.js'
import {
  getClassState, getLocalLogin, getLocalLoginInTransaction, isCurrentClass, isCurrentClassInTransaction,
  runStorageTransaction, withRequestClass,
} from '../storage/queue-storage.js'
import { sameLogin, sameWorkspace, withScopeLogin } from '../session/login-identity.js'
import { connectDataChanges, connectOnlineEvents, createForegroundPolling, observeConnection } from './sync-runtime-effects.js'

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

export function createSyncRuntime({
  store, backendOrigin, gasUrl, fetch, locks, clock, randomUUID, report = defaultReport,
  openChannel, dataChangeFallback, onlineEvents, visibility, foregroundPollMs = 30_000,
}) {
  const listeners = new Set()
  const settledListeners = new Set()
  const receiptListeners = new Set()
  const readListeners = new Set()
  const canSend = typeof locks?.request === 'function'
  let state = Object.freeze({ status: backendOrigin ? 'waiting_for_database' : 'not_configured', sender: null })
  let started = false
  let publishDataChange
  let parts
  let status = state.status
  let active = false
  let stopping
  let wakeAfterStop = false
  let pausedForLogout = false
  let previousLogin
  let previousScope
  let connectionReady
  let queriedToken
  const creationListRequests = new Map()
  const classListRequests = new Map()
  const quickTagsWatchers = new Map()
  let scopeAbort
  const isConnectionReady = () => connectionReady === true
  const requestCurrentRead = () => {
    const scope = previousScope
    if (scope) notify(refreshCreationList, scope)
    return requestRead(scope)
  }
  const polling = createForegroundPolling({
    clock, visibility, interval: foregroundPollMs,
    canRead: () => active && Boolean(previousScope) && previousScope.accountId === previousLogin?.accountId,
    requestRead: requestCurrentRead,
    onReturn: recheckLogin,
  })

  async function recheckLogin() {
    await store.notifyDataChanged()
    if (active) {
      parts.sender.nudge()
      requestCurrentRead()
      if (quickTagsWatchers.has(previousScope)) void refreshQuickTags(previousScope)
    }
  }

  function requestClassList(db, scope, login, signal, quickTagsOnly = false) {
    const key = JSON.stringify([scope.accountId, scope.classId, scope.clearGeneration ?? 0,
      login.workspaceId, login.loggedInAt, login.token, quickTagsOnly])
    const existing = classListRequests.get(key)
    if (existing && !existing.signal?.aborted) return existing.task
    const baseTransport = parts.requestContext.transport
    const transport = quickTagsOnly ? { send: request => baseTransport.send(request, false) } : baseTransport
    const sync = createReadSync({ db, transport, now: clock.now })
    const task = sync.readClasses(scope.accountId, {
      scope: withScopeLogin({ ...scope }, login), signal, reportQuickTags: true, quickTagsOnly,
    }).finally(() => {
      if (classListRequests.get(key)?.task === task) classListRequests.delete(key)
    })
    classListRequests.set(key, { task, signal })
    return task
  }

  async function refreshQuickTags(scope) {
    if (!active || !scope || previousScope !== scope || !scopeAbort) return false
    const signal = scopeAbort.signal
    const { db } = store.getState()
    const login = previousLogin
    if (!isToken(login?.token) || login.requiresLogin || scope.accountId !== login.accountId) return false
    const result = onlineEvents?.navigator?.onLine === false
      ? { kind: 'offline' }
      : await requestClassList(db, scope, login, signal, true)
    if (signal.aborted || !active || previousScope !== scope) return false
    const confirmed = result.kind === 'success' && result.quickTagsConfirmed
    if (confirmed) store.notifyDataChanged()
    for (const listener of quickTagsWatchers.get(scope) ?? []) notify(listener, confirmed)
    return confirmed
  }

  function watchQuickTags(scope, listener) {
    const watchers = quickTagsWatchers.get(scope) ?? new Set()
    quickTagsWatchers.set(scope, watchers)
    watchers.add(listener)
    void refreshQuickTags(scope)
    return () => {
      watchers.delete(listener)
      if (!watchers.size) quickTagsWatchers.delete(scope)
    }
  }

  async function refreshCreationList(scope, classStatus = false) {
    if (!active || onlineEvents?.navigator?.onLine === false) return
    const { db } = store.getState()
    const login = await getLocalLogin(db)
    if (scope.accountId !== login?.accountId || (scope.login && !sameWorkspace(scope.login, login))) return
    const state = await getClassState(db, scope)
    if ((scope.clearGeneration ?? 0) !== (state.clearGeneration ?? 0) ||
        (!classStatus && (!state.classCreation?.outcome || state.classCreation.listed))) return
    const requestScope = withScopeLogin({ ...scope }, login)
    const key = JSON.stringify([scope.accountId, scope.classId, scope.clearGeneration, login.workspaceId,
      login.loggedInAt, state.classCreation?.evidenceRevision, classStatus])
    if (creationListRequests.has(key)) return
    const task = requestClassList(db, requestScope, login, scope === previousScope ? scopeAbort?.signal : undefined)
    creationListRequests.set(key, task)
    try {
      const result = await task
      if (result.kind !== 'success' || !sameWorkspace(login, await getLocalLogin(db)) ||
          !await isCurrentClass(db, scope)) return
      store.notifyDataChanged()
      if (result.presentClassIds.includes(scope.classId)) {
        parts.sender.wake()
        if (previousScope?.classId === scope.classId && previousScope.accountId === scope.accountId) {
          parts.read.wake(scope, login)
          requestRead(requestScope)
        }
      }
    } finally {
      creationListRequests.delete(key)
    }
  }

  function updateConnection(ready, reread = true) {
    const changed = connectionReady !== ready
    connectionReady = ready
    store.setSyncInputs({ offline: !ready })
    if (changed && !ready && reread) requestCurrentRead()
  }

  async function checkReadSession(scope, db, transport) {
    const { accountId, status: readStatus, result } = scope
    if (!active || readStatus !== 'paused' || result?.kind !== 'login_required' ||
        (scope.classId && !await isCurrentClass(db, scope))) return
    const current = await getLocalLogin(db)
    if (current?.accountId !== accountId || current.requiresLogin || !isToken(current.token) ||
        queriedToken === current.token) return

    const outcome = await querySession({
      db, clock,
      transport: {
        send(request) {
          // 查詢會重讀登入紀錄。若這時已換權杖，交給新登入的讀取流程處理。
          if (!active || request.token !== current.token || queriedToken === request.token) {
            return { kind: 'lost', via: 'direct', reason: 'invalid_request' }
          }
          queriedToken = request.token
          return transport.send(withRequestClass(request, scope))
        },
      },
    }, { expected: current, scope })
    if (outcome.kind === 'requires_login') store.notifyDataChanged()
  }

  function getCheckinRoundContext(signal) {
    const current = assemble()
    if (!current) return null
    const { db, transport } = current.requestContext
    // 查閱隨選卡中止。將中止訊號接到原傳輸的 fetch，包含轉送與讀取回應本文。
    const stopped = { kind: 'lost', reason: 'invalid_request' }
    const abortable = createTransport({
      backendOrigin, gasUrl, clock, relayPassStore: current.relayPassStore,
      fetch: (url, options) => {
        signal.throwIfAborted()
        return fetch(url, { ...options, signal: AbortSignal.any([signal, options.signal]) })
      },
    })
    const reader = trackRelaySession({
      db, clock, transport: {
        async send(request) {
          const result = await abortable.send(request)
          return signal.aborted ? stopped : result
        },
      },
    })
    return {
      send(request) {
        if (!isToken(request.token) || signal.aborted) return stopped
        return reader.send(request)
      },
      verifyLogin: scope => checkReadSession({ ...scope, status: 'paused',
        result: { kind: 'login_required' } }, db, transport),
    }
  }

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
    const rawTransport = createTransport({ backendOrigin, gasUrl, fetch, relayPassStore, clock })
    const trackedTransport = trackRelaySession({ db, clock, transport: rawTransport })
    const transport = Object.freeze({
      getRememberedRoute: trackedTransport.getRememberedRoute,
      // 假資料的權杖格式不合規。這裡也擋住登入紀錄剛切換、迴圈仍持鎖的請求。
      async send(request, observe = true) {
        if (request.token != null && !isToken(request.token)) {
          return { kind: 'lost', via: 'direct', reason: 'invalid_request' }
        }
        const expected = request.token ? await getLocalLogin(db) : null
        if (request.token && expected?.token !== request.token) return { kind: 'lost', reason: 'invalid_request' }
        const scope = request.classScope
        const isCurrent = request.token && (async () => {
          try {
            return sameLogin(expected, await getLocalLogin(db)) && (!scope || await isCurrentClass(db, scope))
          } catch {
            return false
          }
        })
        if (scope && !await isCurrent()) return { kind: 'lost', reason: 'invalid_request' }
        const result = await trackedTransport.send(request, expected, isCurrent ? { isCurrent } : undefined)
        if (isCurrent && !await isCurrent()) return result
        if (observe) observeConnection(result, ready => {
          if (onlineEvents?.navigator?.onLine !== false) updateConnection(ready)
        })
        return result
      },
    })
    const read = createReadCoordinator({
      db, transport, ...clock,
      async onDataUpdated(event) {
        if (await isCurrentClass(db, event)) store.notifyDataChanged()
      },
      async onStateChange(readState) {
        if (!await isCurrentClass(db, readState)) return
        const snapshot = Object.freeze({
          ...readState, result: readState.result && Object.freeze(readState.result),
        })
        for (const listener of [...readListeners]) notify(listener, snapshot)
        return checkReadSession(snapshot, db, transport)
      },
    })
    async function scopedEffect(scope) {
      const [login, current] = await runStorageTransaction(db, ['localLogin', 'classState'], 'readonly', tx => Promise.all([
        getLocalLoginInTransaction(tx), isCurrentClassInTransaction(tx, scope),
      ]))
      return active && scope.accountId === login?.accountId && (!scope.login || sameWorkspace(scope.login, login)) &&
        current && login
    }
    async function onReadNeeded(scope) {
      const login = scope.login ? await scopedEffect(scope)
        : active && scope.accountId === previousLogin?.accountId && previousLogin
      if (!login) return
      const bound = withScopeLogin({ ...scope }, login)
      if (scope.quickTags && previousScope?.accountId === scope.accountId) void refreshQuickTags(previousScope)
      read.onReadNeeded(bound)
      if (scope.classStatus) void refreshCreationList(bound, true)
    }
    async function onSettled(event) {
      if (event.login ? !await scopedEffect(event) : !await isCurrentClass(db, event)) return
      const { accountId, classId, op_id, outcome } = event
      const result = Object.freeze({ accountId, classId, op_id, outcome })
      for (const listener of [...settledListeners]) notify(listener, result)
      store.notifyDataChanged()
    }
    async function markRequiresLogin(token, expected, scope) {
      const marked = await markSessionRequiresLogin({ db }, token, expected, scope)
      if (marked) store.notifyDataChanged()
      return marked
    }
    async function onReceipt(event) {
      if (event.login ? !await scopedEffect(event) : !await isCurrentClass(db, event)) return
      for (const listener of [...receiptListeners]) notify(listener, event)
    }
    async function onClassCreationChanged(scope) {
      if (!await scopedEffect(scope)) return
      store.notifyDataChanged()
      await refreshCreationList(scope)
    }
    const requestContext = Object.freeze({
      db, transport, clock, receiptApplier, markRequiresLogin,
      markClassRequiresLogin: markRequiresLogin, onReadNeeded, onSettled, onReceipt, onClassCreationChanged,
    })
    const sender = createSender({
      ...requestContext, relayPassStore, locks,
      isOnline: () => onlineEvents?.navigator?.onLine !== false,
      onStateChange() {
        publish()
        store.notifyDataChanged()
      },
    })
    const logoutTransport = { send: request => rawTransport.send(request, { once: true }) }
    parts = { sender, read, requestContext, relayPassStore, logoutTransport }
    return parts
  }

  function stopWorkers() {
    if (!active) return stopping ?? Promise.resolve()
    active = false
    scopeAbort?.abort()
    scopeAbort = undefined
    // 先設停止標記。兩個元件停下來時都可能同步通知訂閱者。
    polling.update()
    const pending = Promise.resolve().then(() => Promise.all([parts.sender.stop(), parts.read.stop()]))
    stopping = pending.then(() => {
      stopping = undefined
      reconcile()
    })
    return stopping
  }

  function requestRead(scope) {
    if (!active || !scope || scope.accountId !== previousLogin?.accountId) return false
    parts.read.requestRead(withScopeLogin({ ...scope }, scope.login ?? previousLogin))
    return true
  }

  function wake() {
    if (!active) return
    parts.sender.wake()
    parts.read.wake(undefined, previousLogin)
  }

  function reconcile() {
    const { status: appStatus, scope, login } = store.getState()
    const identityChanged = !sameLogin(previousLogin, login)
    const endedWorkspace = previousLogin && !sameWorkspace(previousLogin, login) &&
      (previousLogin.accountId !== login?.accountId || previousLogin.workspaceId || login?.workspaceId)
    const scopeChanged = previousScope?.accountId !== scope?.accountId || previousScope?.classId !== scope?.classId
    const quickTagsScopeChanged = scope !== previousScope
    if (quickTagsScopeChanged || identityChanged) {
      scopeAbort?.abort()
      scopeAbort = undefined
    }
    previousLogin = login
    previousScope = scope
    if (identityChanged) pausedForLogout = false

    if (endedWorkspace && parts) {
      void stopWorkers()
      parts.read.clear()
    }
    if (!assemble()) {
      status = appStatus === 'error' ? 'database_error' : 'waiting_for_database'
    } else if (pausedForLogout) {
      status = 'stopped'
    } else if (!login || !isToken(login.token)) {
      status = 'signed_out'
    } else if (stopping) {
      wakeAfterStop ||= identityChanged
      publish()
      return
    } else {
      status = canSend ? 'running' : 'sender_unavailable'
      const shouldWake = identityChanged || wakeAfterStop
      wakeAfterStop = false
      const entering = !active
      active = true
      if (entering) {
        parts.read.start()
        if (canSend) parts.sender.start()
      }
      const wasPaused = scope && parts.read.getState(scope).status === 'paused'
      if (shouldWake || (entering && wasPaused)) wake()
      // wake 已會重讀原先暫停的班級。
      if ((entering || scopeChanged || shouldWake) && !(wasPaused && (entering || shouldWake))) {
        requestRead(scope)
      }
      if (scope && !scopeAbort) {
        scopeAbort = new AbortController()
        void refreshQuickTags(scope)
      }
      polling.update()
      publish()
      return
    }
    void stopWorkers()
    publish()
  }

  function start() {
    if (started) return
    started = true
    publishDataChange = connectDataChanges(store, openChannel, dataChangeFallback)
    onlineEvents?.addEventListener('pageshow', event => {
      if (event.persisted) void recheckLogin()
    })
    polling.start()
    if (!backendOrigin) {
      report('未設定新版同步的後端位址')
      return
    }
    connectOnlineEvents(onlineEvents, {
      onOnline() {
        store.setSyncInputs({ offline: false })
        if (active) parts.sender.reconnect()
        requestCurrentRead()
        void refreshQuickTags(previousScope)
      },
      onOffline: () => updateConnection(false, false),
    })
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

  // 取消登出時呼叫。依目前的登入紀錄恢復同步，登出後仍維持停止。
  function resume() {
    if (!started || !backendOrigin) return
    pausedForLogout = false
    reconcile()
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
    start, stopAndWait, resume, wake, requestRead, saveRelayPass, isConnectionReady, refreshQuickTags, watchQuickTags,
    signalDataChange: () => publishDataChange?.() ?? false,
    getState: () => state,
    subscribe: listener => subscribeTo(listeners, listener),
    subscribeSettled: listener => subscribeTo(settledListeners, listener),
    subscribeReceipt: listener => subscribeTo(receiptListeners, listener),
    subscribeReadState: listener => subscribeTo(readListeners, listener),
    getReadState: scope => parts?.read.getState(scope) ?? null,
    getTransport: () => assemble()?.requestContext.transport ?? null,
    getRequestContext: () => assemble()?.requestContext ?? null,
    getLogoutTransport: () => assemble()?.logoutTransport,
    getCheckinRoundContext,
    getCancellationContext,
    getAttentionContext,
    operationOptions: Object.freeze({ randomUUID, now: clock.now, isConnectionReady }),
    retryPaused: (scope, opId) => parts?.sender.retryPaused(scope, opId) ?? Promise.resolve(false),
  })
}
