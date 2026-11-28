import process from 'node:process'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { DEMO_SCOPE, DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const date = '2026-11-15'
const today = `${date}T09:00:00+08:00`
const serverTime = new Date(today).toISOString()
const studentIds = [3, 12].map(studentIdOf)
const board = page => page.locator('.ppt-board')
const duty = (student_ids, rev = 1) => ({ entity: 'duty', key: { date }, rev, value: { student_ids } })
const jobs = [
  { entity: 'job', key: { job_id: 'teacher-duty' }, rev: 1, value: { title: '值日生', salary: 100 } },
  { entity: 'setting', key: { key: 'dutyJobId' }, rev: 1, value: { value: 'teacher-duty' } },
]
const defaultResult = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
const shots = process.env.PPT_BOARD_SCREENSHOTS

test.use({ timezoneId: 'Asia/Taipei' })

async function shot(locator, name) {
  if (shots) await locator.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' })
}

async function open(page, rows = [], token) {
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.clock.setFixedTime(new Date(today))
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toBeVisible()
  await page.evaluate(({ rows, token }) => window.__pptTest.board.loadConfirmed({ rows, token }), { rows, token })
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(board(page).getByRole('heading', { name: '村莊布告欄' })).toBeVisible()
}

async function queue(page, store = 'queuedOps') {
  return page.evaluate(storeName => new Promise((resolve, reject) => {
    const open = indexedDB.open('ppt-revamp')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(storeName)
      const result = tx.objectStore(storeName).getAll()
      tx.oncomplete = () => { db.close(); resolve(result.result) }
      tx.onerror = () => { db.close(); reject(tx.error) }
    }
  }), store)
}

async function enterWorkAfterReload(page) {
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest))
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
}

function liveBackend() {
  const origin = process.env.PPT_BACKEND_ORIGIN
  test.skip(!origin, '需要本機契約回覆來源')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  return origin
}

async function contractBackend(context, origin, apply) {
  let classSeq = 1
  const rows = new Map()
  const operations = []
  const transactions = []
  const received = []
  let waitForSend
  let releaseSend
  function setRows(data) {
    for (const row of data) rows.set(JSON.stringify([row.entity, row.key]), row)
  }
  const initialRows = [...DEMO_ROWS, ...jobs]
  setRows(initialRows)
  await context.route('**/api/v2/**', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const reply = json => route.fulfill({ json })
    switch (url.pathname) {
      case '/api/v2/read/classes':
        return reply({ server_time: serverTime, classes: [
          { class_id: DEMO_SCOPE.classId, class_seq: classSeq, rev: 1, value: DEMO_ROWS[0].value, last_export_at: null },
        ] })
      case '/api/v2/read/state':
      case '/api/v2/read/changes': {
        const state = { server_time: serverTime, class_id: DEMO_SCOPE.classId, class_seq: classSeq,
          rows: [...rows.values()], legacy_effects: [], payroll: [], agent_batches: [] }
        return reply(url.pathname.endsWith('/state')
          ? { ...state, transactions: { items: transactions, next: null }, operations: { items: operations, next: null } }
          : { ...state, full: false, since_seq: route.request().postDataJSON().since_seq, transactions, operations })
      }
      case '/api/v2/ops': {
        await waitForSend
        const request = route.request().postDataJSON()
        expect(request.class_id).toBe(DEMO_SCOPE.classId)
        const receipts = request.ops.map(op => {
          received.push(op)
          const common = { op_id: op.op_id, replayed: false, warnings: [], committed_at: null, class_seq: null,
            changes: [], result: defaultResult }
          const change = apply(op, classSeq + 1)
          if (change.code) return { ...common, status: 'rejected', ...change }
          classSeq++
          const { changes = [], result = defaultResult, ledger = [] } = change
          setRows(changes.map(({ entity, key, rev, value, last_op_id }) => ({ entity, key, rev, value, last_op_id })))
          operations.push({ op_id: op.op_id, type: op.type, payload: op.payload, class_seq: classSeq,
            actor_kind: 'teacher', committed_at: serverTime, client_time: op.client_time })
          transactions.push(...ledger)
          return { ...common, status: 'committed', code: 'OK', class_seq: classSeq, committed_at: serverTime, changes, result }
        })
        return reply({ server_time: serverTime, receipts, class_seq: classSeq })
      }
      default: return route.abort()
    }
  })
  return {
    received, setRows,
    holdSending() {
      waitForSend = new Promise(resolve => { releaseSend = resolve })
    },
    enableSending() { releaseSend?.(); waitForSend = undefined },
  }
}

test('名單僅由裝置日期建立，快速重按與重整只留同一筆，待送期間不能發薪', async ({ page }) => {
  await open(page, jobs)
  const field = board(page).getByRole('textbox', { name: '值日生座號' })
  await expect(field).toBeEnabled()
  await page.getByRole('button', { name: '展開月曆' }).click()
  await page.getByRole('dialog', { name: '月曆' }).locator('button[data-date="2026-11-18"]').click()
  await page.getByRole('button', { name: '收起月曆' }).click()
  await field.fill('3 99')
  await field.press('Enter')
  await expect(board(page).getByText('座號範圍 1~25，空格或逗號分隔')).toBeVisible()
  expect(await queue(page)).toEqual([])
  await field.fill('3 12，3')
  await field.evaluate(input => {
    input.form.requestSubmit()
    input.form.requestSubmit()
    input.form.querySelector('button').click()
  })
  await expect(board(page).locator('li')).toHaveText(['3 號 測試03', '12 號 測試12'])
  await expect(board(page).getByRole('button', { name: '發薪' })).toBeDisabled()
  await expect(board(page).getByText('待送', { exact: true })).toBeVisible()
  const queued = await queue(page)
  expect(queued).toMatchObject([{ ...DEMO_SCOPE, type: 'duty.set', payload: { date, student_ids: studentIds }, expect: { rev: 0 } }])
  await shot(board(page), '接線-名單待送')
  await enterWorkAfterReload(page)
  await expect(board(page).getByText('待送', { exact: true })).toBeVisible()
  expect((await queue(page)).map(item => item.op_id)).toEqual(queued.map(item => item.op_id))
})

test('真送出成立與拒絕，重整只依操作與交易復原已發現況', async ({ page, context }) => {
  const origin = liveBackend()
  const backend = await contractBackend(context, origin, (op, seq) => {
    if (op.type === 'duty.set') {
      if (op.expect.rev === 1) return { code: 'STALE_STATE', current: { rev: 1 } }
      return { changes: [{ ...duty(op.payload.student_ids), prev_rev: 0, last_op_id: op.op_id }] }
    }
    expect(op.type).toBe('duty.pay')
    expect(op.expect).toBeUndefined()
    expect(op.payload).toEqual({ date })
    const ledger = studentIds.map((student_id, index) => ({ student_id, transaction_id: `pay-${index}`,
      amount: [83, 90][index], kind: 'payroll', op_id: op.op_id, class_seq: seq, occurred_at: serverTime }))
    return { ledger, result: { ...defaultResult, transactions: ledger.map(tx => tx.transaction_id),
      paid: ledger.map(({ student_id, transaction_id, amount }) => ({ student_id, transaction_id, amount, date })), skipped: [] } }
  })
  backend.holdSending()
  await open(page, jobs, 'a'.repeat(64))
  const field = board(page).getByRole('textbox', { name: '值日生座號' })
  await field.fill('3 12')
  await field.press('Enter')
  await expect(board(page).getByText('待送', { exact: true })).toBeVisible()
  backend.enableSending()
  await expect(board(page).getByRole('button', { name: '發薪' })).toBeEnabled()
  expect(backend.received).toHaveLength(1)
  backend.holdSending()
  await board(page).getByRole('button', { name: '發薪' }).click()
  await expect(board(page).getByRole('button', { name: '待送' })).toBeDisabled()
  const [pay] = await queue(page)
  expect(pay).toMatchObject({ ...DEMO_SCOPE, type: 'duty.pay', payload: { date } })
  expect(pay.expect).toBeUndefined()
  await shot(board(page), '接線-發薪待送')
  backend.enableSending()
  await expect(board(page).getByText('已發放，各人點數不同')).toBeVisible()
  expect(backend.received.map(op => op.op_id)).toContain(pay.op_id)
  await shot(board(page), '接線-發薪異額')
  await enterWorkAfterReload(page)
  await expect(board(page).getByText('已發放，各人點數不同')).toBeVisible()
  await expect(board(page).getByText(/這次發給|待確認|已領過/)).toHaveCount(0)
  await board(page).getByRole('button', { name: '重新設定' }).click()
  await field.fill('3')
  await field.press('Enter')
  await expect(board(page).getByText('值日名單沒有存')).toBeVisible()
  await expect(board(page).locator('li')).toHaveCount(2)
  const [rejected] = await queue(page, 'needsAttention')
  expect(rejected).toMatchObject({ ...DEMO_SCOPE, code: 'STALE_STATE', operation: { type: 'duty.set', payload: { date, student_ids: [studentIds[0]] }, expect: { rev: 1 } } })
  await shot(board(page), '接線-名單拒絕')
})
