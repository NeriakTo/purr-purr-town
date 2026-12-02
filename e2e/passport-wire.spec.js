import process from 'node:process'
import { expect, test } from '@playwright/test'
import { expectCheckinReturn } from './checkin-fixture.js'
import { button, compact, DEMO_ROWS, DEMO_SCOPE, EFFECTS, enter, FIRST, itemButton, NOW, openCard,
  passport, queue, revealBackpack, SAMPLE, SIZE, STREAM, student, studentIdOf, submission, tab, taskRow } from './passport-fixture.js'
import { join } from 'node:path'

const screenshots = process.env.PPT_PASSPORT_SCREENSHOTS
const checkinScreenshots = process.env.PPT_CHECKIN_FLOW_SCREENSHOTS
const origin = process.env.PPT_BACKEND_ORIGIN
const classRow = DEMO_ROWS[0]
const token = 'a'.repeat(64)
const defaultResult = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
const readRow = ({ entity, key, rev, value }) => ({ entity, key, rev, value })

test.use({ timezoneId: 'Asia/Taipei' })
test.beforeEach(() => {
  test.skip(!origin, '需指定本機受控收據入口')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
})

async function shot(page, name) {
  if (!screenshots) return
  await page.screenshot({ path: join(screenshots, page.viewportSize().width + '-' + name + '.png'), animations: 'disabled' })
}

async function contract(context, { seed = [], ledger = [], settleSubmission, retrySubmission } = {}) {
  let classSeq = 1
  const rows = new Map()
  const receipts = new Map()
  const changes = []
  const operations = [...STREAM]
  const transactions = [...ledger]
  const submitted = []
  const cancelled = []
  let hold
  let release
  let lose = false
  let keepUnknown = false
  let reject = null
  let offline = false
  let readHold
  let releaseRead
  let readCount = 0
  const rowId = ({ entity, key }) => JSON.stringify([entity, key])
  const put = row => rows.set(rowId(row), row)
  ;[...DEMO_ROWS, ...SAMPLE, ...seed].forEach(put)
  const assignment = op => {
    const { payload, type } = op
    if (type === 'inventory.use') return { entity: 'inventory_item', key: { item_id: payload.item_id }, value: { status: 'used' } }
    if (type === 'submission.set_status') return { entity: 'submission', key: { task_id: payload.task_id, student_id: payload.student_id }, value: { status: payload.status, assignment_active: true } }
    const { student_id, ...value } = payload
    return { entity: 'student', key: { student_id }, value: type === 'student.set_exempt_rules' ? { exempt_rules: value.rules } : value }
  }
  const rejected = (op, code, current) => ({
    op_id: op.op_id, status: 'rejected', replayed: false, warnings: [], committed_at: null, class_seq: null,
    changes: [], result: defaultResult, code, current,
  })
  function apply(op) {
    if (receipts.has(op.op_id)) return { ...receipts.get(op.op_id), replayed: true }
    if (op.type === 'submission.set_status' && retrySubmission?.(op)) {
      return { op_id: op.op_id, status: 'retry', code: 'SERVER_BUSY' }
    }
    if (reject?.(op)) {
      const item = rows.get(rowId(assignment(op)))
      const code = op.type === 'inventory.use' ? 'ITEM_ALREADY_USED' : 'STALE_STATE'
      return rejected(op, code, { rev: item?.rev, value: item?.value })
    }
    const next = assignment(op)
    const current = rows.get(rowId(next))
    const rev = (current?.rev ?? 0) + 1
    put({ ...next, rev, last_op_id: op.op_id, value: { ...current?.value, ...next.value } })
    const opChanges = [{ ...next, prev_rev: rev - 1, rev, last_op_id: op.op_id }]
    classSeq++
    let result = defaultResult
    if (op.type === 'inventory.use') {
      const transaction_id = 'use-' + classSeq
      transactions.push({ transaction_id, student_id: FIRST, kind: 'item_use', op_id: op.op_id, amount: 0,
        class_seq: classSeq, occurred_at: NOW, effective_at: NOW })
      result = { ...result, transactions: [transaction_id] }
    }
    if (op.type === 'submission.set_status' && settleSubmission) {
      const { entries, ...effects } = settleSubmission(op)
      transactions.push(...entries.map(entry => ({ ...entry, class_seq: classSeq, op_id: op.op_id })))
      result = { ...result, ...effects, transactions: entries.map(entry => entry.transaction_id) }
    }
    const receipt = {
      op_id: op.op_id, status: 'committed', code: 'OK', replayed: false, warnings: [], committed_at: NOW,
      class_seq: classSeq, changes: opChanges, result,
    }
    changes.push({ seq: classSeq, row: rows.get(rowId(next)) })
    operations.push({ op_id: op.op_id, type: op.type, payload: op.payload, class_seq: classSeq,
      actor_kind: 'teacher', committed_at: NOW, client_time: op.client_time })
    receipts.set(op.op_id, receipt)
    return receipt
  }
  await context.route('**/api/v2/**', async route => {
    const target = new URL(route.request().url())
    if (target.origin !== origin) return route.abort()
    const reply = json => route.fulfill({ json })
    switch (target.pathname) {
      case '/api/v2/read/classes':
        return reply({ server_time: NOW, classes: [
          { class_id: DEMO_SCOPE.classId, class_seq: classSeq, rev: classRow.rev, value: classRow.value, last_export_at: null },
        ] })
      case '/api/v2/read/state':
      case '/api/v2/read/changes': {
        readCount++
        await readHold
        if (offline) return route.abort()
        const data = { server_time: NOW, class_id: DEMO_SCOPE.classId, class_seq: classSeq,
          legacy_effects: EFFECTS, payroll: [], agent_batches: [] }
        if (target.pathname.endsWith('/state')) {
          return reply({ ...data, rows: [...rows.values()].map(readRow), transactions: { items: transactions, next: null }, operations: { items: operations, next: null } })
        }
        const { since_seq } = route.request().postDataJSON()
        const incremental = changes.filter(row => row.seq > since_seq).map(change => change.row)
        return reply({ ...data, full: false, since_seq, rows: [...new Map(incremental.map(row => [rowId(row), row])).values()].map(readRow),
          transactions: transactions.filter(row => row.class_seq > since_seq), operations: operations.filter(row => row.class_seq > since_seq) })
      }
      case '/api/v2/ops': {
        const ops = route.request().postDataJSON().ops
        submitted.push(...ops)
        await hold
        if (keepUnknown) return route.abort()
        const decisions = ops.map(apply)
        if (lose) {
          lose = false
          offline = true
          keepUnknown = true
          return route.abort()
        }
        return reply({ server_time: NOW, receipts: decisions, class_seq: classSeq })
      }
      case '/api/v2/ops/cancel': {
        const request = route.request().postDataJSON()
        cancelled.push(request.op_id)
        const receipt = { op_id: request.op_id, status: 'cancelled', code: 'OK', replayed: false,
          committed_at: null, class_seq: null, warnings: [], changes: [], result: defaultResult }
        return reply({ server_time: NOW, receipt })
      }
      default: return route.abort()
    }
  })
  return {
    submitted, cancelled,
    get readCount() { return readCount },
    hold() { hold = new Promise(resolve => { release = resolve }) },
    release() { release?.(); hold = undefined },
    holdRead() { readHold = new Promise(resolve => { releaseRead = resolve }) },
    releaseRead() { releaseRead?.(); readHold = undefined },
    loseReply() { lose = true },
    unknown(value) { keepUnknown = value },
    offline(value) { offline = value },
    reject(callback) { reject = callback },
    foreign(row) { put(row); changes.push({ seq: ++classSeq, row }) },
  }
}

async function openUse(page, id) {
  await revealBackpack(page)
  await itemButton(page, id).click()
  await expect(compact(page).getByText(/確定要核銷/)).toBeVisible()
  await expect(button(compact(page), '核銷')).toBeEnabled()
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬核銷等待、成立、拒絕、結果未知與離線，背包依各道具鍵更新', async ({ page, context }) => {
    await page.setViewportSize({ width, height })
    const backend = await contract(context)
    await enter(page, { token })
    await openCard(page)
    await openUse(page, 'held-a')
    backend.hold()
    await button(compact(page), '核銷').evaluate(button => { button.click(); button.click() })
    await expect.poll(() => backend.submitted.length).toBe(1)
    const [operation] = backend.submitted
    expect(operation).not.toHaveProperty('expect')
    expect(operation.payload).toEqual({ item_id: 'held-a' })
    await expect(itemButton(page, 'held-a')).toBeAttached()
    await expect(compact(page).getByRole('status')).toHaveText('處理中，等伺服器回覆')
    await page.keyboard.press('Escape')
    await expect(compact(page)).toHaveCount(1)
    await shot(page, '核銷處理中')
    backend.release()
    await expect(compact(page).getByRole('status')).toHaveText('已核銷，換座位券已從背包移除')
    await expect(itemButton(page, 'held-a')).toHaveCount(0)
    await expect(itemButton(page, 'held-b')).toHaveCount(1)
    await shot(page, '核銷成立')
    await button(compact(page), '關掉').click()
    await expect(passport(page).getByRole('heading', { name: '道具背包（1）' })).toBeFocused()

    await openUse(page, 'held-b')
    backend.hold()
    backend.reject(op => op.payload.item_id === 'held-b')
    await button(compact(page), '核銷').click()
    await expect.poll(() => backend.submitted.length).toBe(2)
    backend.foreign({ ...SAMPLE.find(row => row.key.item_id === 'held-b'), rev: 2, last_op_id: 'other-device',
      value: { ...SAMPLE.find(row => row.key.item_id === 'held-b').value, status: 'used' } })
    backend.release()
    await expect(compact(page).getByRole('status')).toContainText('沒有核銷：這個道具已經用掉了')
    await expect(compact(page).getByText('背包已照伺服器的資料更新')).toBeVisible()
    await shot(page, '核銷拒絕')
    await button(compact(page), '關掉').click()
    backend.reject(null)
    await page.keyboard.press('Escape')
    await openCard(page, 2)
    await openUse(page, 'held-other')
    backend.unknown(true)
    await button(compact(page), '核銷').click()
    await expect(compact(page).getByText('結果確認中')).toBeVisible()
    await shot(page, '核銷結果確認中')
    const pending = (await queue(page)).pending[0]
    expect(pending.op_id).toBe(backend.submitted.at(-1).op_id)
    await button(compact(page), '關掉').click()
    await expect(itemButton(page, 'held-other')).toHaveCount(1)
    expect((await queue(page)).pending.map(op => op.op_id)).toEqual([pending.op_id])
    await page.evaluate(op => window.__pptTest.passport.cancel(op), pending.op_id)
    await expect.poll(() => backend.cancelled).toEqual([pending.op_id])
    await expect.poll(async () => (await queue(page)).pending).toEqual([])
    backend.unknown(false)
    await expect(itemButton(page, 'held-other')).toBeEnabled()
    await openUse(page, 'held-other')
    backend.offline(true)
    await button(compact(page), '核銷').click()
    await expect(compact(page).getByText('離線時不能核銷，連線後再按')).toBeVisible()
    expect((await queue(page)).pending).toEqual([])
    await shot(page, '核銷離線')
  })
}

for (const [state, reason] of [
  [{ notCreated: true }, '這個班沒有建成，不能再記'],
  [{ classSummary: { status: 'archived' }, classSummaryRev: 8 }, '這個班已封存，不能再記'],
]) {
  test(`${reason}時已開核銷顯示班級原因，背包與存摺可查`, async ({ page, context }) => {
    const backend = await contract(context)
    await enter(page, { token })
    await openCard(page)
    await openUse(page, 'held-a')
    const before = await queue(page)
    await page.evaluate(change => window.__pptTest.studentMode.setClassState(change), state)
    await expect(compact(page).getByText(reason, { exact: true })).toBeVisible()
    await expect(button(compact(page), '核銷')).toHaveCount(0)
    await page.keyboard.press('Enter')
    if (await compact(page).isVisible()) await button(compact(page), '關掉').click()
    await expect(itemButton(page, 'held-a')).toBeDisabled()
    await tab(page, '存摺與操作').click()
    await expect(passport(page).getByText(reason, { exact: true })).toBeVisible()
    await expect(passport(page).getByLabel('金額', { exact: true })).toBeDisabled()
    await expect(button(passport(page), '送出')).toBeDisabled()
    expect(await queue(page)).toEqual(before)
    expect(backend.submitted).toEqual([])
  })
}

test('核銷讀取途中改成沒有建成，確定後才失效也無新增待送', async ({ page, context }) => {
  const backend = await contract(context)
  await enter(page, { token })
  await openCard(page)
  await openUse(page, 'held-a')
  backend.holdRead()
  const initialReads = backend.readCount
  await button(compact(page), '核銷').click()
  await expect.poll(() => backend.readCount).toBeGreaterThan(initialReads)
  await page.evaluate(() => window.__pptTest.passport.lock())
  backend.releaseRead()
  await expect(compact(page).getByRole('status')).toHaveText('沒有核銷')
  await expect(passport(page).getByText('這個班沒有建成，不能再記')).toHaveCount(1)
  expect(backend.submitted).toEqual([])
  expect((await queue(page)).pending).toEqual([])
})

test('離線記任務保持原編號，切班後遲到收據只進原班', async ({ page, context }) => {
  const backend = await contract(context)
  await enter(page, { token })
  await openCard(page)
  backend.unknown(true)
  await context.setOffline(true)
  await button(passport(page).locator('[data-task-id="math"]'), '遲交').click()
  // 等第一次送出失敗並寫完退避期限，再讓固定時鐘走到該期限。
  await expect.poll(async () => (await queue(page)).pending).toMatchObject([
    { status: 'queued', attempts: 1, lastCode: 'RESPONSE_LOST' },
  ])
  const pending = (await queue(page)).pending[0]
  expect(pending.payload).toEqual({ task_id: 'math', student_id: FIRST, status: 'late' })
  expect(pending.nextAttemptAt).toBeGreaterThan(Date.parse(NOW))
  const sentBeforeReconnect = backend.submitted.length
  backend.hold()
  backend.unknown(false)
  await context.setOffline(false)
  await page.clock.setFixedTime(new Date(pending.nextAttemptAt))
  await expect.poll(() => backend.submitted.slice(sentBeforeReconnect).map(op => op.op_id), { timeout: 15_000 }).toContain(pending.op_id)
  const other = { ...DEMO_SCOPE, classId: 'other-scope' }
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), other)
  await expect(passport(page)).toHaveCount(0)
  backend.release()
  expect((await queue(page)).pending).toEqual([])
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await expect.poll(async () => (await queue(page)).pending.length).toBe(0)
  await openCard(page)
  await expect(button(passport(page).locator('[data-task-id="math"]'), '遲交')).toHaveAttribute('aria-pressed', 'true')
  expect(backend.submitted.every(op => op.op_id === pending.op_id)).toBe(true)
})

test('遺失成立回覆重載，從待送用原編號重送', async ({ page, context }) => {
  const backend = await contract(context)
  await enter(page, { token })
  await openCard(page)
  await openUse(page, 'held-a')
  backend.loseReply()
  await button(compact(page), '核銷').click()
  await expect(compact(page).getByText('結果確認中')).toBeVisible()
  const id = backend.submitted[0].op_id
  expect((await queue(page)).pending.map(op => op.op_id)).toContain(id)
  const sendsBeforeReload = backend.submitted.length
  backend.offline(false)
  backend.unknown(false)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.passport))
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.clock.setFixedTime(new Date(Date.parse(NOW) + 30_000))
  await openCard(page)
  await expect.poll(() => backend.submitted.slice(sendsBeforeReload).map(op => op.op_id), { timeout: 15_000 }).toContain(id)
  await expect(itemButton(page, 'held-a')).toHaveCount(0)
  await expect(itemButton(page, 'held-b')).toHaveCount(1)
  await expect.poll(async () => (await queue(page)).pending).toEqual([])
})

test('編輯逐筆成立及拒絕，重讀他台改名保留草稿', async ({ page, context }) => {
  const backend = await contract(context)
  await enter(page, { token })
  await openCard(page)
  await tab(page, '編輯資料').click()
  const name = passport(page).getByRole('textbox', { name: '村民姓名' })
  await name.fill('測試原稿')
  const foreign = student(1, { name: '測試他台' })
  backend.foreign(foreign)
  await page.evaluate(row => window.__pptTest.passport.load({ rows: [row] }), foreign)
  await button(passport(page), '儲存變更').click()
  await expect(passport(page).getByRole('alert')).toHaveText('資料已更新，請核對變更。')
  await expect(name).toHaveValue('測試原稿')
  await expect(passport(page).getByText('村民姓名目前為 測試他台')).toBeVisible()
  await expect(button(passport(page), '儲存變更')).toBeDisabled()
  await button(passport(page), '保留我的變更').click()
  await expect(name).toHaveValue('測試原稿')
  await expect(button(passport(page), '儲存變更')).toBeEnabled()
  expect(backend.submitted).toEqual([])
  await button(passport(page), '取消').click()
  await button(compact(page), '捨棄變更').click()
  await tab(page, '編輯資料').click()
  await name.fill('測試新名')
  await passport(page).getByRole('radio', { name: '在家自學' }).check()
  backend.reject(op => op.type === 'student.set_enrollment')
  await button(passport(page), '儲存變更').click()
  await expect(passport(page).getByText('村民姓名、座號 · 已存好')).toBeVisible()
  await expect(passport(page).getByText(/在學狀態 · 沒存成/)).toBeVisible()
  expect(backend.submitted.map(op => op.type)).toEqual(['student.update_profile', 'student.set_enrollment'])
  await button(passport(page), '重新編輯沒存成的變更').click()
  await expect(passport(page).getByRole('radio', { name: '在家自學' })).toBeChecked()
  await expect(name).toHaveValue('測試新名')
  expect(backend.submitted).toHaveLength(2)
})

for (const scenario of ['實退', '原扣已退', '零分', '拒絕']) {
  test('護照更正收據顯示' + scenario + '，排除獎勵及其他扣分', async ({ page, context }) => {
    const base = { student_id: FIRST, occurred_at: NOW, effective_at: NOW, earned_delta: 0 }
    const original = { ...base, transaction_id: 'original-missing', class_seq: 1, op_id: 'original-submit',
      kind: 'rule_auto', amount: -30, reason: '測試缺交扣分' }
    const correction = { ...base, transaction_id: 'corrected-missing', root_transaction_id: original.transaction_id,
      class_seq: 1, op_id: 'correct-original', kind: 'correction', amount: 10, reason: '測試扣分更正' }
    const refund = { ...base, transaction_id: 'refund-missing', root_transaction_id: original.transaction_id,
      kind: 'reversal', amount: 20 }
    const ledger = [original, correction]
    if (scenario === '原扣已退') ledger.push({ ...refund, class_seq: 1, op_id: 'manual-refund' })
    const missing = { ...submission('math', 'missing'), rev: 2 }
    const backend = await contract(context, {
      seed: [missing], ledger,
      settleSubmission: () => ({
        entries: scenario === '實退' ? [refund] : [],
        effects_reversed: [
          { event: 'daily_quest.complete', effective_amount: 5 },
          { event: 'submission.late', subject_kind: 'task', subject_key: 'history', effective_amount: -9 },
          ...(scenario === '實退' ? [{ event: 'submission.missing', subject_kind: 'task', subject_key: 'math',
            root_transaction_id: original.transaction_id, rule_rev: 1, effective_amount: -20 }] : []),
          ...(scenario === '零分' ? [{ event: 'submission.missing', subject_kind: 'task', subject_key: 'math',
            root_transaction_id: original.transaction_id, rule_rev: 1, effective_amount: 0 }] : []),
        ],
        effects_added: [{ event: 'submission.late', subject_kind: 'task', subject_key: 'math', amount: -5 }],
      }),
    })
    await enter(page, { token, rows: [...SAMPLE, missing] })
    await page.evaluate(items => window.__pptTest.studentMode.writeStream('transactions', items), ledger)
    await page.locator('[data-ppt-task="math"] .ppt-today-card__body').click()
    const overview = page.locator('.ppt-plaza[data-task-overview="math"]')
    await overview.getByRole('button', { name: /護照/ }).and(overview.locator('[data-ppt-student="' + FIRST + '"]')).click()
    const task = taskRow(page, 'math')
    await expect(task.getByRole('combobox', { name: '改狀態' })).toHaveValue('missing')
    const save = button(task, '儲存狀態')
    await expect(save).toBeDisabled()
    await task.getByRole('combobox').selectOption('on_time')
    expect(backend.submitted).toEqual([])
    if (scenario === '拒絕') backend.reject(op => op.type === 'submission.set_status')
    backend.hold()
    await save.click()
    await expect.poll(() => backend.submitted.length).toBe(1)
    expect(backend.submitted[0]).toMatchObject({
      type: 'submission.set_status', payload: { student_id: FIRST, task_id: 'math', status: 'on_time' },
    })
    await expect(task).toContainText('待送')
    await expect(task).not.toContainText('存摺沖回')
    backend.release()
    if (scenario === '拒絕') {
      await expect(task.getByRole('status')).toContainText('資料已更新')
    } else if (scenario !== '實退') {
      await expect(task.getByRole('status')).toContainText('已存好')
    }
    if (scenario === '實退') {
      await expect(task.getByText('存摺沖回原扣的 20 分。', { exact: true })).toBeVisible()
      await tab(page, '存摺與操作').click()
      const transaction = passport(page).getByRole('rowgroup').filter({ has: page.locator('[data-transaction-id="original-missing"]') })
      await expect(transaction).toContainText('已退回')
      await expect(transaction).toContainText('+20')
    } else {
      await expect(task).not.toContainText('存摺沖回')
    }
  })
}

test('全班點收成立十七筆與待送三筆，護照改回後原逐筆紀錄保留', async ({ page, context }) => {
  const studentIds = Array.from({ length: 20 }, (_, index) => studentIdOf(index + 1))
  const missingStudent = studentIdOf(5)
  const waiting = new Set([studentIdOf(18), studentIdOf(19), studentIdOf(20)])
  const roster = studentIds.map((_, index) => student(index + 1, {
    group_key: 'ABCD'[Math.floor(index / 5)],
  }))
  for (let seat = 21; seat <= 25; seat++) roster.push(student(seat, { enrollment_status: 'transferred' }))
  const workRows = [...roster, ...studentIds.map(id => ({ ...submission('math', 'pending', id), rev: 2 }))]
  const receiptEntry = { student_id: missingStudent, occurred_at: NOW, effective_at: NOW, earned_delta: 0 }
  const root = 'checkin-missing-root'
  const effect = { event: 'submission.missing', subject_kind: 'task', subject_key: 'math', root_transaction_id: root }
  const backend = await contract(context, {
    seed: workRows,
    retrySubmission: op => waiting.has(op.payload.student_id),
    settleSubmission(op) {
      if (op.payload.student_id !== missingStudent) return { entries: [] }
      if (op.payload.status === 'missing') return {
        entries: [{ ...receiptEntry, transaction_id: root, kind: 'rule_auto', amount: -20, reason: '缺交扣分' }],
        effects_added: [{ ...effect, amount: -20 }],
      }
      return {
        entries: [{ ...receiptEntry, transaction_id: 'checkin-missing-refund', kind: 'reversal', amount: 20, root_transaction_id: root }],
        effects_reversed: [{ ...effect, rule_rev: 1, effective_amount: -20 }],
      }
    },
  })
  await page.setViewportSize({ width: 1180, height: 820 })
  await enter(page, { token, rows: [...SAMPLE, ...workRows] })
  const body = page.locator('[data-ppt-task="math"] .ppt-today-card__body')
  await body.click()
  const footer = page.locator('.ppt-checkin-footer')
  const mark = seat => page.locator('[data-checkin-student="' + studentIdOf(seat) + '"] .ppt-checkin-card__mark').click()
  await mark(5)
  await button(footer, '遲交').click()
  await mark(8)
  await button(footer, '請假').click()
  await mark(13)
  await button(footer, '完成點收').click()
  const result = page.getByRole('region', { name: '點收結果', exact: true })
  await expectCheckinReturn(page, body)
  await body.click()
  await expect(result).toContainText('17 筆已成立')
  await expect(result).toContainText('3 筆待送')
  await expect(result).not.toContainText('準時 17 人')
  await capture('點收結果列', '.ppt-work-col--plaza')
  await button(result, '展開逐筆').click()
  const detail = page.getByRole('dialog', { name: '點收明細' })
  await expect(detail).toContainText('準時 17 人')
  await expect(detail.getByRole('row').filter({ hasText: '測試05' })).toContainText('缺交')
  await page.keyboard.press('Escape')

  await button(result, '關掉').click()
  await expect(result).toHaveCount(0)
  await expect(body).toContainText('已點收')
  await capture('關掉結果', '.ppt-work-col--today')
  const before = backend.submitted.map(op => op.op_id)
  await body.click()
  await expect(button(result, '復原這次點收')).toBeVisible()
  expect(backend.submitted.map(op => op.op_id)).toEqual(before)

  const card = page.locator('[data-ppt-student="' + missingStudent + '"]')
  await card.click()
  const assignment = taskRow(page, 'math')
  const select = assignment.getByRole('combobox', { name: '改狀態' })
  await expect(select).toHaveValue('missing')
  await capture('護照改點收')
  waiting.clear()
  await page.clock.setFixedTime(new Date(Date.parse(NOW) + 30_000))
  await expect(result).toContainText('20 筆已成立', { timeout: 15_000 })
  await select.selectOption('on_time')
  await button(assignment, '儲存狀態').click()
  await expect(assignment.getByText('存摺沖回原扣的 20 分。')).toBeVisible()
  await capture('存摺沖回')
  await tab(page, '存摺與操作').click()
  const transaction = passport(page).getByRole('rowgroup').filter({ has: page.locator('[data-transaction-id="' + root + '"]') })
  await expect(transaction).toContainText('+20')
  await page.keyboard.press('Escape')
  await expect(card).toContainText('準時')
  await button(result, '展開逐筆').click()
  await expect(detail.getByRole('row').filter({ hasText: '測試05' })).toContainText('缺交')

  async function capture(label, scrollSelector) {
    if (!checkinScreenshots) return
    for (const [width, height] of [[1180, 820], [390, 844]]) {
      await page.setViewportSize({ width, height })
      if (width === 390 && scrollSelector) await page.locator(scrollSelector).evaluate(node => node.scrollIntoView())
      if (width === 1180 && scrollSelector) await page.evaluate(() => scrollTo(0, 0))
      await page.screenshot({ path: join(checkinScreenshots, label + '-' + width + '.png'), animations: 'disabled' })
    }
    await page.setViewportSize({ width: 1180, height: 820 })
  }
})
