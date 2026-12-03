import { splitSubmitBatches } from '../net/batches.js'
import { decideReceipts } from '../queue/receipts.js'
import { getLocalSessionState } from '../session/session.js'
import { withScopeLogin } from '../session/login-identity.js'
import {
  getLocalLogin, getLocalLoginInTransaction, isCurrentClass, runStorageTransaction, withRequestClass,
} from '../storage/queue-storage.js'
import {
  accountChanged, markSending, readAccountOperations, recoverOperations, releaseConnectionBackoff,
  requireAccount, resumePaused, retireStudentProposalQueue, writeReceipts,
} from './sender-storage.js'
import { sendCancellation } from './cancellation.js'
import { committedReceiptEvent, markExpiredRequest, notify } from './request-effects.js'

export const SENDER_LOCK_NAME = 'ppt-revamp-sender'
export const DEFAULT_IDLE_POLL_MS = 3000

const SUBMIT_PATH = '/api/v2/ops'
const SNAPSHOT_STORES = ['localLogin', 'queuedOps']
const defaultClock = {
  now: Date.now,
  setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
  clearTimeout: timer => globalThis.clearTimeout(timer),
}

function waitingForLogin(login, now) {
  return !login.token || login.requiresLogin ||
    (login.expiresAt !== undefined && getLocalSessionState(login, now) === 'expired')
}

function groupByClass(operations) {
  const classes = new Map()
  for (const operation of operations) {
    if (!classes.has(operation.classId)) classes.set(operation.classId, [])
    classes.get(operation.classId).push(operation)
  }
  for (const items of classes.values()) items.sort((left, right) => left.client_seq - right.client_seq)
  return classes
}

function readSnapshot(db) {
  return runStorageTransaction(db, SNAPSHOT_STORES, 'readonly', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    const operations = login ? await readAccountOperations(tx, login.accountId) : []
    return { login, operations }
  })
}

function classState(head, now, accountStatus, wait) {
  const { classId, op_id: opId, status, nextAttemptAt } = head
  const base = { classId, opId }
  if (status === 'paused') return { ...base, status: 'paused' }
  if (status === 'cancelling') {
    const cancelRetryAt = Math.max(nextAttemptAt ?? 0, wait?.retryAt ?? 0)
    return {
      ...base, status: 'waiting_cancel', cancelCode: head.cancelCode ?? null,
      nextAttemptAt: cancelRetryAt > now ? cancelRetryAt : null,
      canMoveToAttention: false,
      waitingForTeacher: head.cancelCode === 'CLASS_FORBIDDEN' && nextAttemptAt === null &&
        wait?.status === 'waiting_cancel' && wait.retryAt === undefined,
    }
  }
  const waitStatus = accountStatus === 'running' ? wait?.status : accountStatus
  if (waitStatus) return { ...base, status: waitStatus }
  if (status === 'sending') return { ...base, status: 'sending' }
  if (nextAttemptAt > now) return { ...base, status: 'waiting_retry', nextAttemptAt }
  return { ...base, status: 'queued' }
}

export function createSender({
  db, transport, relayPassStore, locks, receiptApplier, clock = defaultClock,
  idlePollMs = DEFAULT_IDLE_POLL_MS, onReadNeeded, onStateChange, onSettled, onReceipt, onClassCreationChanged,
  markRequiresLogin, markClassRequiresLogin,
  isOnline = () => true,
}) {
  let state = { hasLock: false, status: 'stopped', accountId: null, classes: [] }
  let active
  let generation = 0
  let waitEpoch = 0
  let interruptSleep
  let reconnected = false

  function getState() {
    return { ...state, classes: state.classes.map(item => ({ ...item })) }
  }

  function publish(next) {
    if (JSON.stringify(next) === JSON.stringify(state)) return
    state = next
    notify(onStateChange, getState())
  }

  function publishClass(next) {
    publish({ ...state, classes: state.classes.map(item => item.classId === next.classId ? next : item) })
  }

  function nudge() {
    generation++
    interruptSleep?.()
  }

  function wake() {
    waitEpoch++
    nudge()
  }

  function reconnect() {
    reconnected = true
    nudge()
  }

  function sleep(delay, signal, roundGeneration) {
    if (signal.aborted || generation !== roundGeneration) return
    return new Promise(resolve => {
      const timer = clock.setTimeout(finish, delay)
      function finish() {
        interruptSleep = undefined
        clock.clearTimeout(timer)
        resolve()
      }
      interruptSleep = finish
    })
  }

  function waitStatus(wait, login, relayPass) {
    if (!wait) return undefined
    if (wait.retryAt !== undefined) return wait.retryAt > clock.now() ? wait.status : undefined
    if (wait.epoch !== waitEpoch) return undefined
    if (wait.status === 'waiting_login') return wait.value === login.token ? wait.status : undefined
    if (wait.status === 'waiting_cancel' || wait.status === 'waiting_class') {
      return wait.token === login.token && wait.value === relayPass ? wait.status : undefined
    }
    return wait.value === relayPass ? wait.status : undefined
  }

  function recordWaits(waits, actions, login, relayPass, epoch) {
    for (const action of actions) {
      const forLogin = action.type === 'wait_for_login'
      const forCancel = action.type === 'wait_for_cancel'
      const forClass = action.type === 'wait_for_class'
      const key = action.level === 'receipt' || forClass ? action.op_id : null
      waits.set(key, {
        status: forLogin ? 'waiting_login' : forCancel ? 'waiting_cancel' : forClass ? 'waiting_class' : 'waiting_relay_pass',
        value: forLogin ? login.token : relayPass,
        token: forCancel || forClass ? login.token : undefined,
        cancelling: action.cancelling ?? false,
        epoch,
      })
    }
  }

  async function processClass({ scope, head, items, view, relayPass, waits, signal, epoch }) {
    if (view.status === 'waiting_cancel') {
      if (!isOnline() || head.nextAttemptAt > clock.now() || waits.has(head.op_id)) return false
      const rememberWait = (wait, token) => recordWaits(waits, [wait], { token }, relayPass, epoch)
      const { read, retryAt, outcome, receiptEvent, creationChanged } = await sendCancellation(
        { db, transport, receiptApplier, clock, markRequiresLogin, markClassRequiresLogin, rememberWait }, scope, head.op_id, signal,
      )
      if (retryAt !== undefined) {
        waits.set(head.op_id, { status: 'waiting_cancel', cancelling: true, retryAt })
      }
      const effectLogin = head.type === 'class.create' || read?.classStatus || read?.quickTags ? scope.login : null
      if (read) notify(onReadNeeded, withScopeLogin(read, effectLogin))
      if (outcome) notify(onSettled, withScopeLogin({ ...scope, op_id: head.op_id, outcome }, effectLogin))
      if (receiptEvent) notify(onReceipt, receiptEvent)
      if (creationChanged) notify(onClassCreationChanged, scope)
      return true
    }
    if (view.status === 'sending') {
      const recovered = await recoverOperations(db, scope.accountId, scope.classId, clock.now, scope.login)
      if (!recovered) publishClass({ ...view, status: 'error', reason: 'invalid_transition' })
      return recovered
    }
    if (view.status !== 'queued') return false
    const candidates = []
    for (const operation of items) {
      if (operation.type === 'submission.propose') break
      if (operation.status !== 'queued' || operation.nextAttemptAt > clock.now() || waits.has(operation.op_id)) break
      if (candidates.length && operation.sendIndividually) break
      candidates.push(operation)
      if (operation.sendIndividually || operation.type === 'class.create') break
    }
    const { bodies, blocked } = splitSubmitBatches({ classId: scope.classId, operations: candidates, relayPass })
    const [bodyText] = bodies
    if (!bodyText) {
      if (blocked) publishClass({ ...view, status: 'blocked', reason: blocked.reason })
      return false
    }

    const ids = JSON.parse(bodyText).ops.map(op => op.op_id)
    const marked = await markSending(db, scope, ids, clock.now, signal)
    if (!marked) return true
    if (marked.waitingForCreation) return false
    if (marked.invalidOpId) {
      publishClass({ ...view, status: 'error', opId: marked.invalidOpId, reason: 'invalid_transition' })
      return false
    }
    if (signal.aborted) return false

    try {
      const login = await getLocalLogin(db)
      requireAccount(login, scope.accountId, scope.login)
      if (waitingForLogin(login, clock.now()) || signal.aborted || !await isCurrentClass(db, scope)) return true
      publishClass({ classId: scope.classId, status: 'sending', opId: head.op_id })
      if (signal.aborted) return false
      const result = await transport.send(withRequestClass({ path: SUBMIT_PATH, token: login.token, bodyText }, scope))

      const { items: sent } = marked
      const decision = decideReceipts({ endpoint: 'submit', items: sent, single: sent.length === 1, result })
      if (signal.aborted || !await isCurrentClass(db, scope)) return false
      await markExpiredRequest(markRequiresLogin, decision.actions, login.token, login, scope, markClassRequiresLogin)
      if (signal.aborted) return false
      const events = []
      const applier = onReceipt ? {
        ...receiptApplier,
        async applyReceipt(tx, receiptScope, receipt) {
          const applied = await receiptApplier.applyReceipt(tx, receiptScope, receipt)
          const event = committedReceiptEvent(receiptScope, candidates.find(op => op.op_id === receipt.op_id), receipt)
          if (event) events.push(event)
          return applied
        },
      } : receiptApplier
      const written = await writeReceipts(db, scope, decision, applier, clock.now)
      recordWaits(waits, written.waiting, login, relayPass, epoch)
      if (written.invalidIds.length) {
        publishClass({ ...view, status: 'error', opId: written.invalidIds[0], reason: 'invalid_transition' })
      }
      if (written.read) notify(onReadNeeded, withScopeLogin(written.read,
        written.read.classStatus || written.read.quickTags || head.type === 'class.create' ? scope.login : written.read.login))
      if (written.creationChanged) notify(onClassCreationChanged, scope)
      for (const event of events) notify(onReceipt, event)
    } catch (error) {
      if (accountChanged(error)) throw error
      // 寫回失敗時仍是送出中，下一輪依已記下的嘗試次數退避。
      publishClass({ ...view, status: 'error', reason: 'send_interrupted' })
    }
    return true
  }

  async function holdLock(signal) {
    let takenOverAccount
    let takenOverWorkspace
    const accountWaits = new Map()
    publish({ hasLock: true, status: 'running', accountId: null, classes: [] })
    while (!signal.aborted) {
      const roundGeneration = generation
      const epoch = waitEpoch
      let deadline = clock.now() + idlePollMs
      try {
        let { login, operations } = await readSnapshot(db)
        if (signal.aborted) break
        const accountId = login?.accountId ?? null
        if (accountId !== takenOverAccount || login?.workspaceId !== takenOverWorkspace) {
          if (accountId !== null) {
            const recovered = await recoverOperations(db, accountId, undefined, undefined, login)
            if (!recovered) {
              publish({ hasLock: true, status: 'error', accountId, classes: [], reason: 'invalid_transition' })
              await sleep(idlePollMs, signal, roundGeneration)
              continue
            }
            const snapshot = await readSnapshot(db)
            login = snapshot.login
            operations = snapshot.operations
            requireAccount(login, accountId)
          }
          if (accountId !== null) accountWaits.delete(accountId)
          takenOverAccount = accountId
          takenOverWorkspace = login?.workspaceId
        }
        if (reconnected && accountId !== null) {
          reconnected = false
          await releaseConnectionBackoff(db, accountId, login)
          const snapshot = await readSnapshot(db)
          login = snapshot.login
          operations = snapshot.operations
          requireAccount(login, accountId)
          notify(onStateChange, getState())
        }

        if (accountId !== null && await retireStudentProposalQueue(db, accountId, operations, login)) {
          const snapshot = await readSnapshot(db)
          login = snapshot.login
          operations = snapshot.operations
          requireAccount(login, accountId)
          notify(onStateChange, getState())
        }
        const classes = groupByClass(operations)
        const waits = accountWaits.get(accountId) ?? new Map()
        if (accountId !== null) accountWaits.set(accountId, waits)
        const relayPass = login?.token && classes.size ? await relayPassStore.read() : undefined
        if (signal.aborted) break
        const byId = new Map(operations.map(operation => [operation.op_id, operation]))
        for (const [id, wait] of waits) {
          const operation = byId.get(id)
          const stale = id !== null && (!operation ||
            wait.cancelling !== (operation.status === 'cancelling') ||
            (wait.cancelling && wait.retryAt === undefined && operation.nextAttemptAt !== null))
          if (stale || (login?.token && !waitStatus(wait, login, relayPass))) waits.delete(id)
        }
        const currentTime = clock.now()
        const status = !login ? 'signed_out'
          : waitingForLogin(login, currentTime) ? 'waiting_login' : waits.get(null)?.status ?? 'running'
        const views = [...classes.values()].map(([head]) => classState(head, currentTime, status, waits.get(head.op_id)))
        publish({ hasLock: true, status, accountId, classes: views })
        if (status === 'running') {
          let changed = false
          for (const view of views) {
            if (signal.aborted || waits.has(null)) break
            if (view.nextAttemptAt != null) deadline = Math.min(deadline, view.nextAttemptAt)
            const items = classes.get(view.classId)
            const { clearGeneration } = items[0]
            const scope = withScopeLogin({ accountId, classId: view.classId, ...(clearGeneration && { clearGeneration }) }, login)
            const progress = await processClass({
              scope, head: items[0], items, view, relayPass, waits, signal, epoch,
            })
            changed ||= progress
          }
          if (changed) continue
        }
      } catch (error) {
        if (accountChanged(error)) {
          takenOverAccount = undefined
          takenOverWorkspace = undefined
          continue
        }
        publish({ ...state, status: 'error', reason: 'queue_unavailable' })
        deadline = clock.now() + idlePollMs
      }
      await sleep(Math.max(0, deadline - clock.now()), signal, roundGeneration)
    }
  }

  async function run(request) {
    try {
      const { signal } = request.controller
      if (signal.aborted) return
      await locks.request(SENDER_LOCK_NAME, { mode: 'exclusive', signal }, async lock => {
        if (lock && !signal.aborted) await holdLock(signal)
      })
    } catch {
      if (!request.controller.signal.aborted) {
        publish({ hasLock: false, status: 'error', accountId: null, classes: [], reason: 'lock_failed' })
      }
    } finally {
      if (state.status !== 'error' || request.controller.signal.aborted) {
        publish({ hasLock: false, status: 'stopped', accountId: null, classes: [] })
      }
    }
  }

  function start() {
    if (active) {
      if (active.controller.signal.aborted) active.restart = true
      return
    }
    if (typeof locks?.request !== 'function') throw new Error('送出迴圈需要 Web Locks')
    if (!Array.isArray(receiptApplier?.stores) || typeof receiptApplier.applyReceipt !== 'function' ||
        typeof receiptApplier.observeSubmitSequence !== 'function') {
      throw new Error('送出迴圈需要收據套用介面')
    }
    if (!Number.isFinite(idlePollMs) || idlePollMs <= 0) throw new Error('重看間隔須為正數')
    const request = { controller: new AbortController(), restart: false }
    active = request
    request.done = Promise.resolve().then(() => run(request))
    // 等舊一輪釋放送出權且停止完成，再處理最後一次啟停要求。
    void request.done.then(() => {
      active = undefined
      if (request.restart) start()
    })
    publish({ hasLock: false, status: 'waiting_lock', accountId: null, classes: [] })
  }

  function stop() {
    const request = active
    if (request) {
      request.restart = false
      request.controller.abort()
    }
    interruptSleep?.()
    // 仍持有送出權直到既有連線回傳，以免正常停止時與接手者同時送出。
    return request?.done ?? Promise.resolve()
  }

  async function retryPaused(scope, opId) {
    try {
      const resumed = await resumePaused(db, scope, opId)
      if (resumed) wake()
      return resumed
    } catch (error) {
      if (accountChanged(error)) return false
      throw new Error('無法恢復待送操作')
    }
  }

  return { start, stop, wake, nudge, reconnect, retryPaused, getState }
}
