import process from 'node:process'
import { expect } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { instant, openClassroomHistory } from './agent-history-classroom-fixture.js'
import { managementRows } from './agent-history-management-fixture.js'

const { apiOrigin } = readE2eSettings(process.env)
const emptyResult = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
export const dutyCard = page => page.locator('.ppt-board__duty')
export const sentPayloads = operations => operations.map(({ type, payload }) => [type, payload])

export async function boardQueue(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('ppt-revamp')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('queuedOps')
      const entries = tx.objectStore('queuedOps').getAll()
      tx.oncomplete = () => { db.close(); resolve(entries.result.sort((a, b) => a.client_seq - b.client_seq)) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }), 'queuedOps')
}

export async function enterDutyBoard(page, { rows = managementRows(), batches = [], section = 'work',
  dateTime = instant, rejectSelection = false, hold = false } = {}) {
  let seq = 2
  const sent = []
  const receiptsById = new Map()
  const operations = []
  let release
  const wait = hold && new Promise(resolve => { release = resolve })
  const rowKey = (entity, key) => JSON.stringify([entity, key])
  const state = new Map(rows.map(row => [rowKey(row.entity, row.key), row]))
  const changeRow = (op, entity, key, patch) => {
    const id = rowKey(entity, key)
    const previous = state.get(id)
    const rev = previous?.rev ?? 0
    const next = { entity, key, rev: rev + 1, value: { ...previous?.value, ...patch }, last_op_id: op.op_id }
    state.set(id, next)
    return [{ ...next, prev_rev: rev, prev_value: previous?.value ?? null }]
  }
  await page.clock.setFixedTime(new Date(dateTime))
  await page.route(apiOrigin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json: { server_time: dateTime, ...json } })
    if (path.endsWith('/read/classes')) return reply({ classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const incremental = path.endsWith('/changes')
      return reply({
        class_id: body.class_id, class_seq: seq, rows: [...state.values()], payroll: [], legacy_effects: [],
        agent_batches: batches,
        ...(incremental ? { full: false, since_seq: body.since_seq,
          operations: operations.filter(op => op.class_seq > body.since_seq), transactions: [] }
          : { operations: { items: operations, next: null }, transactions: { items: [], next: null } }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    await wait
    expect(body.class_id).toBe(DEMO_SCOPE.classId)
    const receipts = body.ops.map(op => {
      if (receiptsById.has(op.op_id)) return { ...receiptsById.get(op.op_id), replayed: true }
      sent.push(op)
      const base = { op_id: op.op_id, replayed: false, warnings: [], result: emptyResult }
      if (op.type === 'setting.set' && rejectSelection) {
        const rejected = { ...base, status: 'rejected', code: 'ENTITY_INACTIVE', changes: [], class_seq: null, committed_at: null }
        receiptsById.set(op.op_id, rejected)
        return rejected
      }
      const { payload } = op
      let changes = []
      switch (op.type) {
        case 'setting.set':
          changes = changeRow(op, 'setting', { key: payload.key }, { value: payload.value })
          break
        case 'job.save': {
          const { job_id, ...fields } = payload
          changes = changeRow(op, 'job', { job_id }, { ...fields, disabled: false })
          break
        }
        case 'duty.set':
          changes = changeRow(op, 'duty', { date: payload.date }, { student_ids: payload.student_ids })
          break
      }
      operations.push({ op_id: op.op_id, type: op.type, payload, class_seq: ++seq,
        actor_kind: 'teacher', committed_at: dateTime, client_time: op.client_time })
      const committed = { ...base, status: 'committed', code: 'OK', changes, class_seq: seq, committed_at: dateTime }
      receiptsById.set(op.op_id, committed)
      return committed
    })
    return reply({ class_seq: seq, receipts })
  })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await page.evaluate(async ({ section, rows }) => {
    const { demoClass, board, shell } = window.__pptTest
    await demoClass.enter()
    await board.loadConfirmed({ rows, token: 'a'.repeat(64), class_seq: 2 })
    shell.navigate(section)
  }, { section, rows })
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  return { sent, release, openHistory: () => openClassroomHistory(page, section) }
}
