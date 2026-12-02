import process from 'node:process'
import { expect } from '@playwright/test'
import { DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { button, clickCommentEntry, dialogOf, enter, semester } from './comments-fixture.js'
import { pinPrompt, saveTestPin, typeTestPin } from './pin-fixture.js'

export const historicalTerm = '114-1'
export const saveType = 'comment_assessment.save'
export const assessmentRow = (seat, value, term = semester, rev = 1) => ({
  entity: 'comment_assessment', key: { student_id: studentIdOf(seat), semester: term }, rev, value,
})

export async function enterAssessment(page, { width, rows = [] } = {}) {
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (stores, ...options) {
      if (this.objectStoreNames.contains('queuedOps')) window.assessmentTestDb = this
      return transaction.call(this, stores, ...options)
    }
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, ...args) {
      if (this.name === 'queuedOps' && value.type === 'comment_assessment.save') {
        window.assessmentTestAttempts = (window.assessmentTestAttempts ?? 0) + 1
        if (window.assessmentTestBlocked) throw new DOMException('測試寫入失敗', 'QuotaExceededError')
      }
      return add.call(this, value, ...args)
    }
  })
  await enter(page, { width, comments: rows })
  const requests = []
  const outcomes = []
  const snapshot = new Map(rows.filter(row => row.entity === 'comment_assessment')
    .map(row => [JSON.stringify(row.key), row]))
  let seq = 2
  const serverTime = '2026-12-01T00:00:00Z'
  const api = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(api.hostname).toBe('127.0.0.1')
  await page.context().route(api.origin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (!path.endsWith('/ops') && !/\/read\/(state|changes)$/.test(path)) return route.fallback()
    const body = route.request().postDataJSON()
    if (!path.endsWith('/ops')) {
      const others = rows.filter(row => row.entity !== 'comment_assessment')
      return route.fulfill({ json: { server_time: serverTime, class_id: body.class_id, class_seq: seq,
        rows: [...DEMO_ROWS, ...others, ...snapshot.values()], legacy_effects: [], payroll: [], agent_batches: [],
        ...(path.endsWith('/state') ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }) } })
    }
    requests.push(...body.ops)
    const receipts = []
    for (const op of body.ops) {
      const code = await (outcomes.shift() ?? 'OK')
      const { student_id, semester: term, ...fields } = op.payload
      const key = { student_id, semester: term }
      const address = JSON.stringify(key)
      const previous = snapshot.get(address)
      const current = { rev: previous?.rev ?? 0, value: previous?.value ?? null }
      const denied = code !== 'OK'
      const receipt = { op_id: op.op_id, replayed: false, status: denied ? 'rejected' : 'committed', code, warnings: [],
        changes: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        class_seq: denied ? null : ++seq, committed_at: denied ? null : serverTime }
      if (denied) receipts.push({ ...receipt, current })
      else {
        const row = { entity: 'comment_assessment', key, rev: current.rev + 1, last_op_id: op.op_id,
          value: { ...previous?.value, ...fields } }
        snapshot.set(address, row)
        receipt.changes.push({ ...row, prev_rev: current.rev, prev_value: current.value })
        receipts.push(receipt)
      }
    }
    return route.fulfill({ json: { server_time: serverTime, receipts, class_seq: seq } })
  })
  return {
    requests,
    connect: () => page.evaluate(value => window.__pptTest.board.loadConfirmed({
      rows: [], class_seq: value, token: 'a'.repeat(64),
    }), seq),
    holdReceipt() {
      let finish
      outcomes.push(new Promise(resolve => { finish = resolve }))
      return finish
    },
    reject: code => { outcomes.push(code) },
    async update(row) {
      snapshot.set(JSON.stringify(row.key), row)
      seq++
      await page.evaluate(row => window.__pptTest.studentMode.writeRows([row]), row)
    },
  }
}

export async function openWithPin(page) {
  await page.evaluate(async () => {
    const url = new URL(location.href)
    url.searchParams.set('demo', '1')
    history.replaceState(null, '', url)
    await window.__pptTest.demoClass.enter()
    window.__pptTest.shell.navigate('work')
  })
  await saveTestPin(page)
  await button(page.locator('.ppt-work-topbar'), '已解鎖').click()
  await clickCommentEntry(page)
  await expect(pinPrompt(page)).toBeVisible()
  await expect(dialogOf(page)).toHaveCount(0)
  await typeTestPin(page)
  const dialog = dialogOf(page)
  await expect(dialog.getByRole('combobox', { name: '學期', exact: true })).toBeVisible()
  return dialog
}

export async function holdAssessmentStorage(page) {
  await page.evaluate(() => new Promise(resolve => {
    window.assessmentTestHolding = true
    const store = window.assessmentTestDb.transaction('queuedOps', 'readwrite').objectStore('queuedOps')
    const hold = () => {
      if (window.assessmentTestHolding) store.count().onsuccess = hold
    }
    store.count().onsuccess = () => { hold(); resolve() }
  }))
  return () => page.evaluate(() => { window.assessmentTestHolding = false })
}

export const blockAssessmentStorage = (page, blocked) => page.evaluate(value => { window.assessmentTestBlocked = value }, blocked)

export async function patchAssessmentStorage(page, store, key, patch, { notify = true } = {}) {
  await page.evaluate(async ({ store, key, patch, notify }) => {
    await new Promise((resolve, reject) => {
      const tx = window.assessmentTestDb.transaction(store, 'readwrite')
      const table = tx.objectStore(store)
      tx.oncomplete = resolve
      tx.onerror = reject
      table.get(key).onsuccess = event => table.put({ ...event.target.result, ...patch })
    })
    if (notify) await window.__pptTest.studentMode.setClassState({})
  }, { store, key, patch, notify })
}

export async function takeAssessmentShot(page, name) {
  if (process.env.PPT_ASSESSMENT_EDITOR_SHOT_DIR) {
    await page.screenshot({ path: process.env.PPT_ASSESSMENT_EDITOR_SHOT_DIR + '/' + name + '.png', animations: 'disabled' })
  }
}
