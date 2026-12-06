import process from 'node:process'
import { expect, test } from '@playwright/test'
import { button, DAY, DEMO_ROWS, DEMO_SCOPE, enter, FIRST, openCard, passport, queue, SECOND, studentIdOf, submission, task, taskRow } from './passport-fixture.js'
import { readLogin, storage } from './teacher-entry-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

test.use({ timezoneId: 'Asia/Taipei' })

const taskId = 'old-work'
const title = '測試舊作業長名稱'.repeat(4)
const question = page => page.getByRole('alertdialog', { name: '這是舊版留下的紀錄' })
const candidate = (transaction_id, reason, flags) => ({
  transaction_id, reason, effective_amount: -7, effective_at: '2026-11-12T06:00:00Z', ...flags,
})
const candidates = [
  candidate('late', '作業遲交', { default_listed: true }),
  candidate('suggested', '作業缺交', { default_listed: true, suggested: true }),
  candidate('other', '測試其他扣分'.repeat(7), { default_listed: false }),
]
const effect = (student_id, entries = candidates) => ({
  effect_id: 'effect-' + student_id, task_id: taskId, student_id, status: 'legacy_unresolved', candidates: entries,
})

async function seed(page, { date = '2026-11-12', status = 'missing', entries = candidates, token } = {}) {
  await enter(page, { rows: [task(taskId, title, date), submission(taskId, status),
    submission(taskId, 'pending', SECOND)], effects: [effect(FIRST, entries), effect(SECOND, [])], token })
}

async function overview(page, id = taskId) {
  const entry = page.locator('[data-ppt-function="tasks"]:visible')
  await revealWorkFunctions(page)
  await entry.click()
  const root = page.getByRole('dialog', { name: '任務總覽' })
  const card = root.locator('[data-task-overview-card="' + id + '"]')
  await button(card, '展開').click()
  return { root, card }
}

const nameButton = (card, state = '缺交', name = '測試01') =>
  card.getByRole('button', { name: new RegExp(name + ' ' + state + '$') })
const confirm = page => button(question(page), '確定並改狀態')
async function selectClass(page) {
  await page.waitForFunction(() => Boolean(window.__pptTest?.passport))
  await page.evaluate(scope => {
    window.__pptTest.studentMode.selectClass(scope)
    window.__pptTest.shell.navigate('work')
  }, DEMO_SCOPE)
}
async function none(page) {
  await question(page).getByRole('radio', { name: '沒有扣分' }).check()
}

async function clearClass(page) {
  await revealWorkFunctions(page)
  await button(page, '村莊設定').click()
  await button(page.getByRole('tabpanel', { name: '一般設定' }), '清除此班級本地資料').click()
  await button(page.getByRole('alertdialog', { name: /清除.*在這台裝置的資料/ }), '清除').click()
  await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeVisible()
}

function assertPair(ops, { status, student = FIRST, resolution = 'none', extra = {}, expectFirst = { rev: 1 } }) {
  expect(ops).toHaveLength(2)
  const [resolve, update] = ops
  expect(resolve.batch_id).toBeTruthy()
  expect(resolve.type).toBe('legacy_effect.resolve')
  expect(resolve.expect).toEqual(expectFirst)
  expect(resolve.payload).toEqual({ effect_id: effect(student).effect_id, resolution, ...extra })
  expect(update).toMatchObject({ type: 'submission.set_status', batch_id: resolve.batch_id,
    client_seq: resolve.client_seq + 1, payload: { task_id: taskId, student_id: student, status } })
  expect(update.expect).toEqual({ after_op: resolve.op_id })
}

for (const width of [1180, 820, 390]) {
  test(width + ' 寬兩入口的候選、鍵盤、取消與回焦', async ({ page }, info) => {
    expect(new URL(info.project.use.baseURL).hostname).toBe('127.0.0.1')
    expect(new URL(process.env.PPT_BACKEND_ORIGIN).hostname).toBe('127.0.0.1')
    await page.setViewportSize({ width, height: 844 })
    await seed(page)
    const { root, card } = await overview(page)
    const opener = nameButton(card)
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(question(page)).toBeVisible()
    await expect(confirm(page)).toBeDisabled()
    await expect(question(page).getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(question(page).getByRole('radio').first()).toHaveAccessibleName(/作業缺交/)
    const all = question(page).getByRole('checkbox', { name: '也列其他扣分' })
    await all.check()
    await question(page).getByRole('radio', { name: /測試其他扣分/ }).check()
    await all.uncheck()
    await expect(confirm(page)).toBeDisabled()
    for (const key of ['Tab', 'Shift+Tab']) {
      await page.keyboard.press(key)
      await expect(question(page).locator(':focus')).toHaveCount(1)
    }
    expect(await question(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    if (process.env.PPT_LEGACY_SHOTS) await page.screenshot({ path: process.env.PPT_LEGACY_SHOTS + '/' + width + '-總覽.png' })
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    await button(root, '關閉').click()
    await openCard(page)
    const exempt = button(taskRow(page, taskId), '免交')
    await exempt.focus()
    await page.keyboard.press('Space')
    await expect(question(page)).toBeVisible()
    expect(await question(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    if (process.env.PPT_LEGACY_SHOTS) await page.screenshot({ path: process.env.PPT_LEGACY_SHOTS + '/' + width + '-護照.png' })
    await button(question(page), '取消').click()
    await expect(exempt).toBeFocused()
    expect((await queue(page)).pending).toEqual([])
  })
}

test('總覽直接補交保留舊扣分，之後可用補交尾筆裁決且只入列一組', async ({ page }) => {
  await seed(page)
  const { root, card } = await overview(page)
  await card.getByRole('button', { name: /測試01 記成補交/ }).click()
  await expect(nameButton(card, '補交')).toBeVisible()
  const [makeup] = (await queue(page)).pending
  expect(makeup).toMatchObject({ type: 'submission.set_status', payload: { status: 'makeup' } })
  await expect(card.getByRole('button', { name: /測試01 記成補交/ })).toHaveCount(0)
  await nameButton(card, '補交').click()
  await question(page).getByRole('radio', { name: /作業缺交/ }).check()
  await expect(confirm(page)).toBeDisabled()
  await question(page).getByRole('radio', { name: '缺交扣分' }).check()
  await confirm(page).evaluate(node => { node.click(); node.click() })
  await expect(question(page)).toHaveCount(0)
  await expect(root.getByText('待送 2')).toBeVisible()
  assertPair((await queue(page)).pending.slice(1), { status: 'pending', resolution: 'link',
    extra: { transaction_id: 'suggested', event: 'submission.missing' }, expectFirst: { after_op: makeup.op_id } })
  await expect(nameButton(card, '待收')).toBeDisabled()
  await expect(button(root, '復原')).toHaveCount(0)
})

for (const placement of ['所選日期', '歷史補登', '指定任務']) {
  test('護照' + placement + '回答空候選，提交後直接改狀態', async ({ page }) => {
    await seed(page, { date: placement === '指定任務' ? DAY : undefined, entries: [] })
    if (placement === '所選日期') await page.evaluate(() => window.__pptTest.passport.showDay('2026-11-12'))
    if (placement === '指定任務') {
      await page.locator('[data-ppt-task="' + taskId + '"] .ppt-today-card__body').click()
      await page.locator('[data-checkin-student="' + FIRST + '"]').getByRole('button', { name: /護照/ }).click()
      const row = taskRow(page, taskId)
      await row.getByRole('combobox', { name: '改狀態' }).selectOption('exempt')
      await expect(question(page)).toHaveCount(0)
      expect((await queue(page)).pending).toEqual([])
      await button(row, '儲存狀態').click()
    } else {
      await openCard(page)
      await button(taskRow(page, taskId), placement === '歷史補登' ? '準時' : '免交').click()
    }
    await expect(question(page)).toBeVisible()
    await none(page)
    await confirm(page).click()
    await expect(question(page)).toHaveCount(0)
    await expect(passport(page).getByText('待送 2', { exact: true })).toBeVisible()
    if (placement === '歷史補登') {
      await expect(taskRow(page, taskId)).toHaveCount(0)
      await expect(passport(page).getByRole('tab', { name: '任務' })).toBeFocused()
    }
    if (placement === '指定任務') {
      const active = taskRow(page, taskId).locator(':focus')
      await expect(active).toHaveCount(1)
      expect(await active.evaluate(node => node.matches('select:not(:disabled), h4'))).toBe(true)
    }
    assertPair((await queue(page)).pending, { status: placement === '歷史補登' ? 'on_time' : 'exempt' })
  })
}

for (const notify of [true, false]) {
  test('開題後班級成為只能看，通知 ' + notify + ' 時零入列', async ({ page }) => {
    await seed(page)
    const { root, card } = await overview(page)
    await nameButton(card).click()
    await none(page)
    await page.evaluate(notify => window.__pptTest.passport.lock({ notify }), notify)
    if (notify) {
      await expect(confirm(page)).toBeDisabled()
      await expect(question(page).getByText('這個班沒有建成，不能再記')).toBeVisible()
      await page.keyboard.press('Escape')
    } else {
      await confirm(page).click()
      await expect(root.getByText('這個班沒有建成，不能再記')).toBeVisible()
    }
    expect((await queue(page)).pending).toEqual([])
  })
}

for (const [state, reason, archiving] of [
  [{ classSummary: { status: 'archived' }, classSummaryRev: 8 }, '這個班已封存，不能再記'],
  [{ classStatusReadRequired: true }, '班級資料更新中，請稍候'],
  [{ classSummary: { status: 'active' }, classSummaryRev: 8 }, '正在封存，暫時不能再記', true],
]) {
  test(reason + '，護照已開問答和兩入口只能看', async ({ page }) => {
    await seed(page)
    await openCard(page)
    const row = taskRow(page, taskId)
    await button(row, '免交').click()
    await none(page)
    if (archiving) {
      await storage(page, 'queuedOps', 'put', undefined, {
        ...DEMO_SCOPE, type: 'class.set_status', op_id: 'test-archive', client_seq: 1,
        status: 'queued', payload: { status: 'archived' },
      })
    }
    await page.evaluate(value => window.__pptTest.studentMode.setClassState(value), state)
    await expect(question(page).getByRole('status')).toHaveText(reason)
    await expect(confirm(page)).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(row).toBeVisible()
    await expect(button(row, '補交')).toBeDisabled()
    await button(passport(page), '關閉').click()
    const { root, card } = await overview(page)
    await expect(root.getByText(reason, { exact: true })).toBeVisible()
    await expect(nameButton(card)).toBeDisabled()
    expect((await queue(page)).pending.map(op => op.op_id)).toEqual(archiving ? ['test-archive'] : [])
  })
}

test('舊效果有讀取缺口時兩入口暫停，補齊空候選後可重新發起', async ({ page }) => {
  await seed(page, { entries: [] })
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ seenSeq: 2 }))
  const { root, card } = await overview(page)
  await expect(nameButton(card)).toBeDisabled()
  await expect(card.getByText('已有較新的紀錄，請核對目前狀態。')).toHaveCount(2)
  await button(root, '關閉').click()
  await openCard(page)
  const row = taskRow(page, taskId)
  await expect(button(row, '免交')).toBeDisabled()
  await expect(button(row, '補交')).toBeDisabled()
  expect((await queue(page)).pending).toEqual([])
  await page.evaluate(({ rows, effects }) => window.__pptTest.passport.load({ rows, effects, seq: 2 }), {
    rows: [task(taskId, title, '2026-11-12'), submission(taskId, 'missing'), submission(taskId, 'pending', SECOND)],
    effects: [effect(FIRST, []), effect(SECOND, [])],
  })
  await button(row, '免交').click()
  await expect(question(page).getByRole('radio')).toHaveCount(1)
  await none(page)
  await confirm(page).click()
  await expect(question(page)).toHaveCount(0)
  assertPair((await queue(page)).pending, { status: 'exempt' })
})

test('專用示範由真入口完成兩列，本機結算且未送出後端請求', async ({ page, baseURL }) => {
  const requests = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin !== new URL(baseURL).origin || url.pathname.startsWith('/api/') || request.method() !== 'GET') {
      requests.push(request.method() + ' ' + url.pathname)
    }
  })
  await page.clock.setFixedTime(new Date('2026-11-15T01:00:00Z'))
  await page.goto('./?demo=1&scenario=legacy-effect')
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  await openCard(page)
  const passbook = passport(page).getByRole('tab', { name: '存摺與操作' })
  const oldDebit = passport(page).locator('[data-transaction-id="legacy-effect-demo-deduction"]')
  await passbook.click()
  await expect(oldDebit.locator('.ppt-passbook-amount')).toHaveText('-7')
  await expect(passport(page).locator('.ppt-passbook-child')).toHaveCount(0)
  await button(passport(page), '關閉').click()
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="tasks"]:visible').click()
  const root = page.getByRole('dialog', { name: '任務總覽' })
  const card = root.locator('[data-task-overview-card]').filter({ hasText: '測試舊扣分作業' })
  await button(card, '展開').click()
  await nameButton(card).click()
  await question(page).getByRole('radio', { name: /作業缺交/ }).check()
  await confirm(page).click()
  await expect(root.getByText('已成立 2 筆')).toBeVisible()
  await expect(root.getByText('退回 7 分')).toBeVisible()
  await expect(nameButton(card, '待收')).toBeVisible()
  await button(root, '關閉').click()
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="history"]:visible').click()
  const history = page.getByRole('dialog', { name: '村莊歷史' })
  await history.getByRole('button', { name: '已過期任務補登', exact: true }).click()
  const historyCard = history.locator('[data-history-card]').filter({ hasText: '測試舊扣分作業' })
  await button(historyCard, '展開').click()
  await expect(historyCard.getByRole('button', { name: /測試01 記成待收/ })).toHaveAttribute('aria-pressed', 'true')
  await button(history, '關閉').click()
  await openCard(page)
  const first = passport(page).locator('[data-task-id]').filter({ hasText: '測試舊扣分作業' })
  await expect(button(first, '待收')).toHaveAttribute('aria-pressed', 'true')
  await expect(first.getByText('舊資料')).toHaveCount(0)
  await passbook.click()
  await expect(oldDebit.locator('.ppt-passbook-amount')).toHaveText('-7')
  await expect(passport(page).locator('.ppt-passbook-child .ppt-passbook-amount')).toHaveText('+7')
  await button(passport(page), '關閉').click()
  await openCard(page, 2)
  const row = passport(page).locator('[data-task-id]').filter({ hasText: '測試舊扣分作業' })
  await button(row, '免交').click()
  await none(page)
  await confirm(page).click()
  await expect(passport(page).getByText('已成立 2 筆')).toBeVisible()
  const address = [DEMO_SCOPE.accountId, DEMO_SCOPE.classId]
  const readDerived = () => storage(page, 'derivedState', 'get', address)
  const readLedger = () => storage(page, 'readTransactions', 'getAll')
  const derived = await readDerived()
  expect(derived.legacy_effects.map(effect => effect.status)).toEqual(['reversed', 'dismissed'])
  const ledger = await readLedger()
  expect(ledger.map(tx => [tx.kind, tx.amount])).toEqual(expect.arrayContaining([['legacy_general', -7], ['reversal', 7]]))
  expect(ledger).toHaveLength(2)
  await page.reload()
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  expect(await readDerived()).toEqual(derived)
  expect(await readLedger()).toEqual(ledger)
  const login = await readLogin(page)
  await clearClass(page)
  await page.reload()
  await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeVisible()
  expect(await readLogin(page)).toEqual(login)
  expect(await readDerived()).toBeUndefined()
  expect(await readLedger()).toEqual([])
  expect(await storage(page, 'checkInDrafts', 'getAll')).toEqual([])
  expect(requests).toEqual([])
})

test('沒有示範旗標就不播種舊扣分情境', async ({ page }) => {
  await page.goto('./?scenario=legacy-effect')
  await page.waitForFunction(() => Boolean(window.__pptTest?.passport))
  expect(await storage(page, 'derivedState', 'getAll')).toEqual([])
  expect(await storage(page, 'readTransactions', 'getAll')).toEqual([])
})

test('批次全數略過仍能逐列回答，補交批次只入一筆', async ({ page }) => {
  await seed(page, { status: 'pending' })
  const { root, card } = await overview(page)
  await button(card, '批次操作').click()
  for (const name of [/測試01/, /測試02/]) await card.getByRole('checkbox', { name }).check()
  await button(root, '遲交').click()
  await expect(card.getByText('這筆舊紀錄的扣分還沒裁決。')).toHaveCount(2)
  expect((await queue(page)).pending).toEqual([])
  await button(root, '取消').click()
  await nameButton(card, '待收').click()
  await expect(question(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await button(card, '批次操作').click()
  await card.getByRole('checkbox', { name: /測試01/ }).check()
  await button(root, '補交').click()
  expect((await queue(page)).pending).toMatchObject([{ type: 'submission.set_status', payload: { status: 'makeup' } }])
})

test('混批略過兩筆舊列，只有一般列入列並列入結果', async ({ page }) => {
  const third = studentIdOf(3)
  await enter(page, {
    rows: [task(taskId, title, '2026-11-12'), ...[FIRST, SECOND, third].map(id => submission(taskId, 'pending', id))],
    effects: [effect(FIRST, []), effect(SECOND, [])],
  })
  const { root, card } = await overview(page)
  await button(card, '批次操作').click()
  for (const name of [/測試01/, /測試02/, /測試03/]) await card.getByRole('checkbox', { name }).check()
  await button(root, '遲交').click()
  await expect(card.getByText('這筆舊紀錄的扣分還沒裁決。')).toHaveCount(2)
  await expect(root.getByText('待送 1', { exact: true })).toBeVisible()
  expect((await queue(page)).pending).toMatchObject([{ type: 'submission.set_status', payload: { student_id: third, status: 'late' } }])
  for (const name of ['測試01', '測試02']) {
    await nameButton(card, '待收', name).click()
    await expect(question(page)).toBeVisible()
    await page.keyboard.press('Escape')
  }
  expect((await queue(page)).pending).toHaveLength(1)
})

test('兩分頁分別由總覽與護照提交，已變更候選及同列輸家皆零入列', async ({ page, context }, info) => {
  await seed(page)
  const { card, root } = await overview(page)
  await nameButton(card).click()
  const other = await context.newPage()
  await other.clock.setFixedTime(new Date('2026-11-15T01:00:00Z'))
  await other.goto(info.project.use.baseURL)
  await selectClass(other)
  await openCard(other)
  const exempt = button(taskRow(other, taskId), '免交')
  await exempt.click()
  await question(other).getByRole('radio', { name: /作業遲交/ }).check()
  await page.evaluate(effects => window.__pptTest.passport.load({ rows: [], effects }),
    [effect(FIRST, candidates.map(item => ({ ...item, effective_amount: -9 }))), effect(SECOND, [])])
  await confirm(other).click()
  const changed = '已有較新的紀錄，請核對目前狀態。'
  await expect(passport(other).getByText(changed)).toBeVisible()
  expect((await queue(page)).pending).toEqual([])
  await exempt.click()
  await none(other)
  await none(page)
  await Promise.all([confirm(page).click(), confirm(other).click()])
  await expect.poll(async () => (await queue(page)).pending.length).toBe(2)
  const [resolve, update] = (await queue(page)).pending
  expect(update.expect).toEqual({ after_op: resolve.op_id })
  const loser = update.payload.status === 'pending' ? passport(other) : root
  await expect(loser.getByText(changed)).toBeVisible()
})

test('第二筆本機入列失敗時，原列、操作索引、計數器及配對一起回滾', async ({ page }) => {
  await seed(page)
  const { root, card } = await overview(page)
  await nameButton(card).click()
  await none(page)
  const stores = ['queuedOps', 'queuedTargets', 'queueCounters', 'checkInDrafts']
  const inspect = () => Promise.all(stores.map(store => storage(page, store, 'getAll')))
  const before = await inspect()
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, ...keys) {
      if (this.name === 'queuedOps' && value.type === 'submission.set_status') {
        IDBObjectStore.prototype.add = add
        throw new DOMException('測試第二筆失敗', 'AbortError')
      }
      return add.call(this, value, ...keys)
    }
  })
  await confirm(page).click()
  await expect(question(page)).toHaveCount(0)
  await expect(root.getByRole('alert').filter({ hasText: /有變更未送成/ })).toBeVisible()
  expect(await inspect()).toEqual(before)
  await expect(nameButton(card)).toBeEnabled()
})

test('同帳號新登入時舊問答不能入列，舊畫面無成功訊息', async ({ page }) => {
  await seed(page)
  const { root, card } = await overview(page)
  await nameButton(card).click()
  await none(page)
  const login = await readLogin(page)
  await storage(page, 'localLogin', 'put', 'current',
    { ...login, loggedInAt: login.loggedInAt + 1, workspaceId: '測試新登入工作階段' })
  await confirm(page).click()
  await expect(question(page)).toHaveCount(0)
  await expect(root.getByText('已成立 2 筆')).toHaveCount(0)
  expect((await queue(page)).pending).toEqual([])
  expect(await storage(page, 'checkInDrafts', 'getAll')).toEqual([])
})

for (const [mode, entry] of [['link', '總覽'], ['none', '護照'], ['reject', '總覽'], ['partial', '護照'],
  ['clear-committed', '總覽'], ['clear-rejected', '護照'], ['retry', '護照'], ['lost', '總覽']]) {
  test(entry + ' 雙收據 ' + mode + ' 的請求次序、原處結果與需要處理', async ({ page, context }) => {
    const origin = new URL(process.env.PPT_BACKEND_ORIGIN)
    expect(origin.hostname).toBe('127.0.0.1')
    const sent = []
    const held = Promise.withResolvers()
    const reply = Promise.withResolvers()
    const clear = mode.startsWith('clear-')
    let row = submission(taskId, 'missing')
    let effectRow = effect(FIRST)
    let seq = 1
    const settled = new Map()
    const serverTime = '2026-11-15T01:00:00Z'
    await context.route(origin.origin + '/api/v2/**', async route => {
      const path = new URL(route.request().url()).pathname
      const body = route.request().postDataJSON()
      const json = data => route.fulfill({ json: { server_time: serverTime, ...data } })
      if (path.endsWith('/read/classes')) return json({ classes: [] })
      if (/\/read\/(state|changes)$/.test(path)) {
        if (seq > 1) await held.promise
        const full = path.endsWith('/state')
        return json({ class_id: body.class_id, class_seq: seq, rows: [...DEMO_ROWS,
          task(taskId, title, '2026-11-12'), row, submission(taskId, 'pending', SECOND)],
        legacy_effects: [effectRow, effect(SECOND, [])], payroll: [], agent_batches: [],
        ...(full ? { operations: { items: [], next: null }, transactions: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, operations: [], transactions: [] }) })
      }
      if (path.endsWith('/ops/lookup')) return json({ class_seq: seq,
        results: body.op_ids.map(id => settled.get(id)).filter(Boolean) })
      if (!path.endsWith('/ops')) return route.abort()
      sent.push(body)
      const receipts = body.ops.map(op => {
        if (settled.has(op.op_id)) return { ...settled.get(op.op_id), replayed: true }
        const resolve = op.type === 'legacy_effect.resolve'
        const undo = op.type === 'op.undo'
        if (mode === 'retry' && !resolve && sent.length === 1) {
          return { op_id: op.op_id, status: 'retry', code: 'SERVER_BUSY' }
        }
        const code = ['reject', 'clear-rejected'].includes(mode) ? resolve ? 'TX_NOT_REVERSIBLE' : 'STALE_STATE'
          : mode === 'partial' && !resolve ? 'STALE_STATE' : 'OK'
        const ok = code === 'OK'
        let changes = []
        if (ok) {
          row = { ...row, prev_value: row.value, prev_rev: row.rev, rev: row.rev + 1,
            value: { ...row.value, status: undo ? row.prev_value.status : resolve ? row.value.status : op.payload.status },
            last_op_id: op.op_id }
          changes = [row]
          if (resolve) effectRow = { ...effectRow, status: mode === 'link' ? 'active' : 'dismissed', candidates: [] }
        }
        const refund = mode === 'link' && !resolve && !undo && ok
        const receipt = { op_id: op.op_id, status: ok ? 'committed' : 'rejected', code, replayed: false,
          class_seq: ok ? ++seq : null, committed_at: ok ? serverTime : null, changes, warning: null,
          warnings: refund ? [{ code: 'LEGACY_DAY_NO_DAILY_QUEST' }] : [],
          result: { noop: false, transactions: refund ? ['refund'] : [], effects_added: [],
            effects_reversed: refund ? [{ event: 'submission.missing', subject_key: taskId, effective_amount: -7 }] : [] } }
        settled.set(op.op_id, receipt)
        return receipt
      })
      if (mode === 'lost' && sent.length === 1) return route.abort('connectionreset')
      if (clear || (mode === 'retry' && sent.length > 1)) await reply.promise
      return json({ receipts, class_seq: seq }).catch(error => {
        if (!clear) throw error
      })
    })
    try {
      await seed(page, { token: 'a'.repeat(64) })
      let root
      if (entry === '總覽') {
        const opened = await overview(page)
        root = opened.root
        await nameButton(opened.card).click()
      } else {
        await openCard(page)
        root = passport(page)
        await button(taskRow(page, taskId), '免交').click()
      }
      const link = ['link', 'reject'].includes(mode)
      await question(page).getByRole('radio', { name: link ? /作業缺交/ : '沒有扣分' }).check()
      await confirm(page).click()
      await expect.poll(() => sent.length).toBeGreaterThan(0)
      const [body] = sent
      assertPair(body.ops.map(op => ({ ...op, batch_id: body.batch_id })), {
        status: entry === '總覽' ? 'pending' : 'exempt',
        resolution: link ? 'link' : 'none',
        extra: link ? { transaction_id: 'suggested' } : {},
      })
      if (clear) {
        const other = await context.newPage()
        await other.clock.setFixedTime(new Date(serverTime))
        await other.goto('./')
        await selectClass(other)
        const login = await readLogin(page)
        await clearClass(other)
        await expect(root).toHaveCount(0)
        expect(await readLogin(other)).toEqual(login)
        reply.resolve()
        await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeVisible()
        const stores = ['confirmedRows', 'derivedState', 'checkInDrafts', 'queuedOps', 'queuedTargets', 'needsAttention']
        for (const name of stores) expect(await storage(other, name, 'getAll')).toEqual([])
        const state = await storage(other, 'classState', 'get', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId])
        expect(state).toMatchObject({ clearGeneration: 1, clearedLocally: true })
      } else if (mode === 'retry') {
        await expect(root.getByText('已成立 1 筆')).toBeVisible()
        await expect(root.getByText('待送 1', { exact: true })).toBeVisible()
        await expect(root.getByText('退回 7 分')).toHaveCount(0)
        await expect(button(root, '復原')).toHaveCount(0)
        await page.clock.setFixedTime(new Date('2026-11-15T01:01:00Z'))
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        await expect.poll(() => sent.length, { timeout: 12_000 }).toBeGreaterThan(1)
        expect(sent[1].ops).toEqual([body.ops[1]])
        reply.resolve()
        await expect(root.getByText('已成立 2 筆')).toBeVisible()
      } else if (mode === 'lost') {
        await expect(root.getByText('待送 2', { exact: true })).toBeVisible()
        await page.clock.setFixedTime(new Date('2026-11-15T01:01:00Z'))
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        await expect.poll(() => sent.length, { timeout: 12_000 }).toBeGreaterThan(1)
        expect(sent[1].ops).toEqual(body.ops)
        expect(sent[1].batch_id).toEqual(body.batch_id)
        await expect(root.getByText('已成立 2 筆')).toBeVisible()
      } else if (mode === 'reject') {
        await expect(root.getByText('這一筆扣分現在不能連結，請重新選擇。')).toBeVisible()
        await expect.poll(async () => (await queue(page)).attention.map(record => record.code).sort())
          .toEqual(['STALE_STATE', 'TX_NOT_REVERSIBLE'])
        expect(sent).toHaveLength(1)
        await nameButton(root.locator('[data-task-overview-card="' + taskId + '"]')).click()
        await expect(question(page).getByRole('radio', { name: /作業缺交/ })).toHaveCount(0)
        await expect(question(page).getByRole('radio', { name: /作業遲交/ })).toBeVisible()
        await expect(confirm(page)).toBeDisabled()
        await page.keyboard.press('Escape')
      } else if (mode === 'partial') {
        await expect(root.getByText('這筆舊扣分已裁決，狀態未改成。')).toBeVisible()
        await expect(button(taskRow(page, taskId), '免交')).toBeDisabled()
        expect((await queue(page)).attention.map(record => record.code)).toEqual(['STALE_STATE'])
        held.resolve()
        await button(taskRow(page, taskId), '免交').click()
        await expect.poll(() => sent.length).toBeGreaterThan(1)
        expect(sent[1].ops).toMatchObject([{ type: 'submission.set_status', expect: { rev: 2 },
          payload: { task_id: taskId, student_id: FIRST, status: 'exempt' } }])
        await expect(question(page)).toHaveCount(0)
      } else {
        await expect(root.getByText('已成立 2 筆')).toBeVisible()
        await expect(root.getByText('退回 7 分')).toHaveCount(link ? 1 : 0)
        if (link) {
          held.resolve()
          await button(root, '復原').click()
          await expect.poll(() => sent.length).toBeGreaterThan(1)
          expect(sent[1].ops).toMatchObject([{ type: 'op.undo', payload: { target_op_id: body.ops[1].op_id } }])
          await expect(root.getByText('已復原 1 筆')).toBeVisible()
          await expect(nameButton(root.locator('[data-task-overview-card="' + taskId + '"]'))).toBeVisible()
        }
      }
    } finally {
      held.resolve()
      reply.resolve()
    }
  })
}

test('離線提交後重整保留兩筆原件，另一入口不能追加補交', async ({ page, context }) => {
  await seed(page)
  await context.setOffline(true)
  const { card } = await overview(page)
  await nameButton(card).click()
  await none(page)
  await confirm(page).click()
  await expect(question(page)).toHaveCount(0)
  const first = (await queue(page)).pending
  assertPair(first, { status: 'pending' })
  await context.setOffline(false)
  await page.reload()
  await selectClass(page)
  await openCard(page)
  const row = taskRow(page, taskId)
  await expect(row.getByText('待送')).toBeVisible()
  await expect(button(row, '補交')).toBeDisabled()
  expect((await queue(page)).pending).toEqual(first)
})

test('學生點收切換後兩個老師入口皆不可到達', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-15T01:00:00Z'))
  await page.goto('./?demo=1&scenario=legacy-effect')
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="tasks"]:visible').click()
  const root = page.getByRole('dialog', { name: '任務總覽' })
  const card = root.locator('[data-task-overview-card]').filter({ hasText: '測試舊扣分作業' })
  await button(card, '展開').click()
  await nameButton(card).click()
  await expect(question(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await button(root, '關閉').click()
  await revealWorkFunctions(page)
  await button(page, '學生點收').click()
  const setup = page.getByRole('alertdialog', { name: '先設一組老師密碼' })
  await setup.getByLabel('老師密碼', { exact: true }).fill('2468')
  await setup.getByLabel('再輸入一次').fill('2468')
  await button(setup, '設好並進入').click()
  await expect(page.getByRole('button', { name: '退出', exact: true })).toBeVisible()
  await expect(question(page)).toHaveCount(0)
  await expect(page.locator('[data-ppt-function="tasks"]')).toHaveCount(0)
  await expect(page.locator('.ppt-plaza-card')).toHaveCount(0)
  expect((await queue(page)).pending).toEqual([])
})
