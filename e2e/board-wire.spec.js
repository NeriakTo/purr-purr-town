import { writeFile } from 'node:fs/promises'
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

async function record(name, operations) {
  if (!shots) return
  const body = JSON.stringify(operations, null, 2)
  await writeFile(join(shots, '..', name + '.json'), body + '\n')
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

async function enterWorkAfterReload(page, scope = DEMO_SCOPE) {
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest))
  await page.evaluate(target => window.__pptTest.board.enterScope(target), scope)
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
  await record('B1-名單待送', queued)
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
  await record('B1-發薪及重設', [{ ...DEMO_SCOPE, ...backend.received[0] }, pay, rejected])
})

test('發薪空成立不打勾，拒絕依同一筆待處理顯示並保留名單', async ({ page, context }) => {
  const origin = liveBackend()
  const roster = duty(studentIds)
  const backend = await contractBackend(context, origin, op => {
    expect(op.type).toBe('duty.pay')
    expect(op.payload).toEqual({ date })
    if (backend.received.length === 1) return { result: { ...defaultResult, noop: true, paid: [], skipped: [] } }
    return { code: 'INVALID_TRANSITION' }
  })
  backend.setRows([roster])
  await open(page, [...jobs, roster], 'a'.repeat(64))
  const pay = board(page).getByRole('button', { name: '發薪' })
  await pay.click()
  await expect.poll(() => backend.received.length).toBe(1)
  await expect(pay).toBeEnabled()
  await expect(board(page).getByRole('button', { name: '已發放' })).toHaveCount(0)
  await enterWorkAfterReload(page)
  await expect(pay).toBeEnabled()
  await pay.click()
  await expect(board(page).getByText('發薪沒成功')).toBeVisible()
  await expect(board(page).locator('li')).toHaveCount(2)
  const [rejection] = await queue(page, 'needsAttention')
  expect(rejection).toMatchObject({ ...DEMO_SCOPE, op_id: backend.received[1].op_id, code: 'INVALID_TRANSITION' })
  expect(rejection.op_id).not.toBe(backend.received[0].op_id)
  await enterWorkAfterReload(page)
  await expect(board(page).getByText('發薪沒成功')).toBeVisible()
  await shot(board(page), '接線-發薪拒絕')
  await record('B1-發薪空成立及拒絕', [{ ...DEMO_SCOPE, ...backend.received[0] }, rejection])
})

const announcement = (id, text, { color = null, rotation = null, rev = 1, removed = false } = {}) => ({
  entity: 'announcement', key: { announcement_id: id }, rev, value: { text, color, rotation, removed },
})
const gear = page => page.getByRole('button', { name: '編輯村莊布告欄' })
const editor = page => page.getByRole('dialog', { name: '村莊布告欄' })
const note = (page, id) => editor(page).locator('[data-board-row]').filter({ has: page.locator('textarea') })
  .and(editor(page).locator(`[data-board-row="${id}"]`))
const content = locator => locator.getByRole('textbox', { name: '公告內容' })
const save = locator => locator.getByRole('button', { name: '儲存', exact: true })
const remove = locator => locator.getByRole('button', { name: '移除', exact: true })

test('公告新增、單改字與移除各建一筆，重整後仍是待送', async ({ page }) => {
  const a = announcement('a', '第一張', { color: '#f5e1ff', rotation: 5 })
  const b = announcement('b', '第二張', { color: '', rotation: null, rev: 3 })
  await open(page, [a, b])
  await expect(board(page).getByText('第一張')).toHaveAttribute('data-board-color', '5')
  await gear(page).click()
  await content(note(page, 'a')).fill('第一張草稿')
  await content(note(page, 'b')).fill('第二張送出')
  await save(note(page, 'b')).click()
  await expect(note(page, 'b').getByText('儲存待送')).toBeVisible()
  await expect(content(note(page, 'a'))).toHaveValue('第一張草稿')
  const [edited] = await queue(page)
  expect(edited).toMatchObject({ ...DEMO_SCOPE, type: 'announcement.save',
    payload: { announcement_id: 'b', text: '第二張送出', color: '', rotation: null }, expect: { rev: 3 } })
  const add = editor(page).getByRole('textbox', { name: '新增公告' })
  await add.fill('第三張')
  await editor(page).getByRole('button', { name: '新增', exact: true }).click()
  const added = editor(page).locator('[data-board-row]').last()
  await expect(content(added)).toHaveValue('第三張')
  await expect(added.getByText('新增待送')).toBeVisible()
  const queued = await queue(page)
  expect(queued).toHaveLength(2)
  const newOp = queued.find(op => op.op_id !== edited.op_id)
  expect(newOp).toMatchObject({ type: 'announcement.save',
    payload: { announcement_id: /^[0-9a-f-]+$/, text: '第三張', color: 'white' }, expect: { rev: 0 } })
  await remove(note(page, 'a')).click()
  await expect(note(page, 'a')).toHaveCount(0)
  await expect(editor(page).getByText('移除待送：第一張')).toBeVisible()
  const operations = await queue(page)
  expect(operations).toHaveLength(3)
  expect(operations.find(op => op.type === 'announcement.remove')).toMatchObject({
    expect: { rev: 1 }, payload: { announcement_id: 'a' },
  })
  await shot(editor(page), '接線-W13-逐則待送')
  await enterWorkAfterReload(page)
  await gear(page).click()
  await expect(editor(page).getByText('移除待送：第一張')).toBeVisible()
  await expect(added.getByText('新增待送')).toBeVisible()
  expect((await queue(page)).map(op => op.op_id).sort()).toEqual(operations.map(op => op.op_id).sort())
  await record('B2-逐則待送', operations)
})

test('公告在編輯與排隊後收到同列更新，拒絕只標原列並保留相鄰草稿', async ({ page, context }) => {
  const origin = liveBackend()
  const a = announcement('a', '原始甲', { color: '#FFF', rotation: 1 })
  const b = announcement('b', '原始乙', { color: '#FFE0E0', rotation: 5 })
  const backend = await contractBackend(context, origin, (op) => {
    const { announcement_id: id } = op.payload
    if (id === 'b') return { code: 'STALE_STATE', current: { rev: 3 } }
    const change = announcement(id, op.payload.text, { color: op.payload.color, rotation: op.payload.rotation, rev: 2 })
    return { changes: [{ ...change, prev_rev: 1, last_op_id: op.op_id }] }
  })
  backend.setRows([a, b])
  backend.holdSending()
  await open(page, [a, b], 'a'.repeat(64))
  await gear(page).click()
  await content(note(page, 'a')).fill('甲的草稿')
  await content(note(page, 'b')).fill('乙的草稿')
  const external = announcement('b', '他端編輯', { color: 'mint', rev: 2 })
  await page.evaluate(row => window.__pptTest.board.loadConfirmed({ rows: [row] }), external)
  await expect(content(note(page, 'b'))).toHaveValue('乙的草稿')
  await expect(note(page, 'b').getByRole('alert')).toHaveCount(0)
  await save(note(page, 'b')).click()
  await expect(note(page, 'b').getByText('儲存待送')).toBeVisible()
  const [queued] = await queue(page)
  expect(queued).toMatchObject({ ...DEMO_SCOPE, type: 'announcement.save', expect: { rev: 1 },
    payload: { announcement_id: 'b', text: '乙的草稿', color: '#FFE0E0', rotation: 5 } })
  const newest = announcement('b', '他端再次編輯', { color: 'mint', rev: 3 })
  backend.setRows([newest])
  await page.evaluate(row => window.__pptTest.board.loadConfirmed({ rows: [row] }), newest)
  backend.enableSending()
  await expect(note(page, 'b').getByText('這一則剛被另一台裝置改過，你的修改沒有存')).toBeVisible()
  await expect(note(page, 'b').getByText('已儲存')).toHaveCount(0)
  await expect(content(note(page, 'b'))).toHaveValue('他端再次編輯')
  await expect(content(note(page, 'a'))).toHaveValue('甲的草稿')
  await shot(editor(page), '接線-W13-同列衝突')
  await save(note(page, 'a')).click()
  await expect(note(page, 'a').getByText('已儲存')).toBeVisible()
  expect(backend.received.map(op => op.payload.announcement_id)).toEqual(['b', 'a'])
  await shot(editor(page), '接線-W13-逐欄成立')
  await enterWorkAfterReload(page)
  await gear(page).click()
  await expect(note(page, 'b').getByText('沒有存', { exact: true })).toBeVisible()
  await expect(content(note(page, 'a'))).toHaveValue('甲的草稿')
  await expect(note(page, 'a').getByText('已儲存')).toHaveCount(0)
  await record('B2-同列衝突', [{ ...queued, settlement: (await queue(page, 'needsAttention'))[0] }])
})

test('公告明選色、追加排尾、移除成立與拒絕，重整依確認列復原', async ({ page, context }) => {
  const origin = liveBackend()
  const rows = [
    announcement('a', '移除後會回來', { color: '未知色', rotation: 1 }),
    announcement('b', '成立後會移除', { color: 'white', rotation: 5 }),
    announcement('c', '選擇色票', { color: '#FFF', rotation: null }),
  ]
  const backend = await contractBackend(context, origin, op => {
    const { announcement_id: id, text, color, rotation } = op.payload
    if (id === 'a') return { code: 'STALE_STATE', current: { rev: 1 } }
    if (text === '新增遭拒') return { code: 'INVALID_TRANSITION' }
    const original = rows.find(row => row.key.announcement_id === id)
    const prev_rev = original?.rev ?? 0
    const removed = op.type === 'announcement.remove'
    const value = removed ? { ...original.value, removed } : { text, color, rotation, removed }
    return { changes: [{ ...announcement(id, value.text, { ...value, rev: prev_rev + 1 }), prev_rev, last_op_id: op.op_id }] }
  })
  backend.setRows(rows)
  await open(page, rows, 'a'.repeat(64))
  await gear(page).click()
  const c = note(page, 'c')
  await c.getByRole('button', { name: '顏色' }).click()
  await c.getByRole('button', { name: '薄荷' }).click()
  await save(c).click()
  await expect(c.getByText('已儲存')).toBeVisible()
  expect(backend.received[0]).toMatchObject({
    payload: { announcement_id: 'c', text: '選擇色票', color: 'mint', rotation: null }, expect: { rev: 1 },
  })
  const addField = editor(page).getByRole('textbox', { name: '新增公告' })
  for (const text of ['新增遭拒', '新增甲', '新增乙']) {
    await addField.fill(text)
    await editor(page).getByRole('button', { name: '新增', exact: true }).click()
    if (text === '新增遭拒') {
      await expect(editor(page).getByRole('alert')).toHaveText('公告沒有存')
      await expect(editor(page).getByText('已儲存')).toHaveCount(1)
    } else {
      const last = editor(page).locator('[data-board-row]').last()
      await expect(content(last)).toHaveValue(text)
      await expect(last.getByText('已儲存')).toBeVisible()
    }
  }
  await remove(note(page, 'a')).click()
  await expect(note(page, 'a').getByText('公告沒有移除')).toBeVisible()
  await remove(note(page, 'b')).click()
  await expect(editor(page).getByText('已移除')).toBeVisible()
  await expect(note(page, 'b')).toHaveCount(0)
  await shot(editor(page), '接線-W13-移除成立與拒絕')
  await enterWorkAfterReload(page)
  await gear(page).click()
  await expect(note(page, 'a').getByText('公告沒有移除')).toBeVisible()
  await expect(editor(page).getByText('已移除')).toHaveCount(0)
  await expect(note(page, 'b')).toHaveCount(0)
  await expect(content(editor(page).locator('[data-board-row]').nth(2))).toHaveValue('新增甲')
  await expect(content(editor(page).locator('[data-board-row]').nth(3))).toHaveValue('新增乙')
  await record('B2-成立與拒絕', backend.received.map(op => ({ ...DEMO_SCOPE, ...op })))
})

test('同源雙頁同公告及同日名單的待送只跟隨班級，切回及重整保持原操作', async ({ page, context }) => {
  const original = announcement('a', '甲班原稿')
  const other = { ...DEMO_SCOPE, classId: 'second-board-class' }
  await open(page, [...jobs, original])
  await page.evaluate(({ scope, rows }) => window.__pptTest.board.loadConfirmed({ scope, rows }), {
    scope: other, rows: [...DEMO_ROWS, ...jobs, duty([studentIds[1]]), announcement('a', '乙班原稿')],
  })
  const second = await context.newPage()
  await second.clock.setFixedTime(new Date(today))
  await enterWorkAfterReload(second, other)
  await expect(board(second).getByText('乙班原稿')).toBeVisible()
  await expect(board(second).locator('li')).toHaveText(['12 號 測試12'])
  const field = board(page).getByRole('textbox', { name: '值日生座號' })
  await field.fill('3')
  await field.press('Enter')
  await gear(page).click()
  await content(note(page, 'a')).fill('甲班送出')
  await save(note(page, 'a')).click()
  await expect(note(page, 'a').getByText('儲存待送')).toBeVisible()
  await enterWorkAfterReload(second, other)
  await expect(board(second).getByText('乙班原稿')).toBeVisible()
  await expect(board(second).getByText('待送', { exact: true })).toHaveCount(0)
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), other)
  await expect(editor(page)).toHaveCount(0)
  await expect(board(page).getByText('乙班原稿')).toBeVisible()
  await enterWorkAfterReload(page)
  await expect(board(page).getByText('甲班送出')).toBeVisible()
  await expect(board(page).getByText('待送', { exact: true })).toHaveCount(2)
  const actual = await queue(page)
  expect(actual).toHaveLength(2)
  expect(actual.every(op => op.classId === DEMO_SCOPE.classId && op.accountId === DEMO_SCOPE.accountId)).toBe(true)
  await record('B3-雙頁雙班', actual)
})
