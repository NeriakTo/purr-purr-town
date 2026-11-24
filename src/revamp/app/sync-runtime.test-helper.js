import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers'
import { IDBFactory } from 'fake-indexeddb'
import { expect, vi } from 'vitest'
import submit from '../../../docs/revamp/frontend-queue/samples/submit-committed.json'
import read from '../../../docs/revamp/frontend-queue/samples/read-state.json'
import changes from '../../../docs/revamp/frontend-queue/samples/read-changes-incremental.json'
import cancel from '../../../docs/revamp/frontend-queue/samples/cancel-new.json'
import lookup from '../../../docs/revamp/frontend-queue/samples/lookup.json'
import requestError from '../../../docs/revamp/frontend-queue/samples/request-error.json'
import { createOperation } from '../ops/index.js'
import { login } from '../session/session.js'
import { listOperations, openQueueDatabase } from '../storage/queue-storage.js'
import { deferred } from '../read/read-fixtures.test-helper.js'
import { now, token, newToken, scope, relayPass, until } from '../sender/settlement-fixtures.test-helper.js'
import { createAppStore } from './app-store.js'
import { createSyncRuntime } from './sync-runtime.js'

export { deferred, token, newToken, scope, relayPass, until }
export const origin = 'https://backend.invalid'
export const gasUrl = 'https://relay.invalid/exec'
export const routes = {
  login: '/api/v2/auth/login', session: '/api/v2/auth/session', submit: '/api/v2/ops',
  cancel: '/api/v2/ops/cancel', lookup: '/api/v2/ops/lookup',
  state: '/api/v2/read/state', changes: '/api/v2/read/changes',
}
const submission = submit.receipts[1].changes[0]
export const submissionKey = submission.key
export const http = (body, status = 200) => new Response(JSON.stringify(body), { status })
export const authError = () => http({ ...requestError, error: { code: 'AUTH_EXPIRED' } }, 401)
export const relayError = code => http({ ok: false, code })
export const relayHttp = async response => http({
  ok: true, status: response.status, body_b64: Buffer.from(await response.text()).toString('base64'),
})

export async function flush() {
  for (let turn = 0; turn < 35; turn++) await new Promise(resolve => setImmediate(resolve))
}

function createClock() {
  let time = now
  let nextId = 0
  const timers = new Map()
  return {
    now: () => time,
    setTimeout(callback, delay) {
      timers.set(++nextId, { callback, at: time + delay })
      return nextId
    },
    clearTimeout: id => timers.delete(id),
    sleeping: () => [...timers.values()].some(timer => timer.at - time === 3000),
    async advance(ms) {
      const end = time + ms
      while (true) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        const [id, timer] = next
        time = timer.at
        timers.delete(id)
        timer.callback()
        await flush()
      }
      time = end
      await flush()
    },
  }
}

function receipt(op_id, class_seq) {
  return {
    ...submit.receipts[1], op_id, class_seq,
    changes: [{ ...submission, last_op_id: op_id }],
  }
}

export async function fixture(overrides = {}) {
  const { factory = new IDBFactory(), ...settings } = overrides
  const db = await openQueueDatabase({ factory })
  const store = createAppStore({ openDatabase: () => Promise.resolve(db) })
  await store.start()
  const clock = createClock()
  const locks = { request: vi.fn(async (name, _options, callback) => callback({ name })) }
  const report = vi.fn()
  const requests = []
  let nextToken = token
  let seq = 1

  const respond = ({ path, body }) => {
    switch (path) {
      case routes.login:
        return http({
          server_time: new Date(clock.now()).toISOString(), expires_at: '2026-04-02T03:04:05Z',
          token: nextToken, teacher: { id: scope.accountId, name: '測試稱呼' }, device_marker: 'cd'.repeat(32),
        })
      case routes.submit:
        return http({ ...submit, class_seq: seq, receipts: body.ops.map(op => receipt(op.op_id, seq)) })
      case routes.state:
        return http({ ...read, class_id: body.class_id, class_seq: seq,
          transactions: { ...read.transactions, items: [], next_cursor: null, has_more: false },
          operations: { ...read.operations, items: [], next_cursor: null, has_more: false },
        })
      case routes.changes:
        return http({ ...changes, class_id: body.class_id, class_seq: seq })
      case routes.cancel:
        return http({ ...cancel, receipt: { ...cancel.receipt, op_id: body.op_id } })
      case routes.lookup:
        return http({ ...lookup, class_seq: seq, results: body.op_ids.map(id => ({
          status: 'found', op_id: id, receipt: receipt(id, seq),
        })) })
      default:
        throw new Error('未設定測試回應')
    }
  }
  let handler = respond
  const fetch = vi.fn(async (url, options) => {
    const via = url === gasUrl ? 'gas' : 'direct'
    const payload = JSON.parse(options.body)
    const request = via === 'gas'
      ? { via, ...payload, body: JSON.parse(payload.body_text) }
      : { via, path: new URL(url).pathname, token: options.headers.Authorization?.slice(7), body: payload }
    requests.push(request)
    return handler(request)
  })

  const runtime = createSyncRuntime({ store, clock, locks, fetch, backendOrigin: origin, randomUUID, report, ...settings })
  const sendRecords = () => requests.filter(request => request.path === routes.submit)
  const readRecords = () => requests.filter(request => [routes.state, routes.changes].includes(request.path))
  return {
    db, store, runtime, clock, fetch, requests, locks, report, sendRecords, readRecords,
    respond, setHandler: value => { handler = value }, setSeq: value => { seq = value },
    async signIn(value = token) {
      nextToken = value
      const result = await login({ db, transport: runtime.getTransport(), clock }, {
        name: '測試登入', passcode: '測試用假密碼',
      })
      expect(result.kind).toBe('success')
      store.notifyDataChanged()
      await until(() => store.getState().login?.token === value)
    },
    async enqueue(status = 'missing') {
      const result = await createOperation(db, scope, 'submission.set_status', { ...submissionKey, status }, runtime.operationOptions)
      expect(result.kind).toBe('created')
      return result.operation
    },
    queue: () => listOperations(db, scope),
    async drained() { await until(async () => !(await listOperations(db, scope)).length) },
    async waitRead(classScope = scope) {
      await until(() => {
        const state = runtime.getReadState(classScope)
        return state?.result && state.status !== 'reading'
      })
    },
    async close() {
      await runtime.stopAndWait()
      db.close()
    },
  }
}
