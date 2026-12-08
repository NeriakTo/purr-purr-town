import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { deliveryDetails } from './delivery-fixture.js'
import { DEMO_SCOPE, enter, row, student } from './passport-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'
import { pinHeader, saveTestPin } from './pin-fixture.js'
import { active, back, boot, button, cardButton, intercept, password, renewedToken, response, secondTeacher, secondToken,
  signIn, storage, teacher, token } from './teacher-entry-fixture.js'

const avatars = JSON.parse(readFileSync(new URL('../src/revamp/avatar/avatar-catalog.json', import.meta.url), 'utf8')).avatars
const validAvatar = value => avatars.some(({ key }) => value === 'v2:' + key)

const opener = page => button(page, '新增村民')
const dialog = page => page.getByRole('dialog', { name: '新增村民', exact: true })
const name = form => form.getByLabel('村民姓名')
const seat = form => form.getByLabel('座號')
const submit = form => button(form, '新增')
const card = (page, text) => page.locator('.ppt-plaza-card').filter({ hasText: text })
const classKey = [DEMO_SCOPE.accountId, DEMO_SCOPE.classId]
const queue = async page => (await storage(page, 'queuedOps', 'getAll')).sort((a, b) => a.client_seq - b.client_seq)
function expectPair(operations) {
  expect(operations).toHaveLength(2)
  const [add, avatar] = operations
  expect(add.type).toBe('student.add')
  expect(add.expect).toBeUndefined()
  expect(avatar).toMatchObject({ type: 'student.update_profile', expect: { after_op: add.op_id },
    client_seq: add.client_seq + 1, payload: { student_id: add.payload.student_id } })
  expect(Object.keys(avatar.payload).sort()).toEqual(['avatar', 'student_id'])
  expect(validAvatar(avatar.payload.avatar)).toBeTruthy()
  expect(avatar.op_id).not.toBe(add.op_id)
  return [add, avatar]
}
const readState = page => storage(page, 'classState', 'get', classKey)
const notifyPolicy = (page, state) => page.evaluate(({ state, scope }) => window.__pptTest.studentMode.setClassState(state, scope),
  { state, scope: DEMO_SCOPE })
const queuedState = page => Promise.all(['queuedOps', 'queuedTargets', 'queueCounters'].map(store => storage(page, store, 'getAll')))
async function photo(page, width, file) {
  const dir = process.env.PPT_ADD_VILLAGER_SHOTS
  if (dir) await page.screenshot({ path: join(dir, width + '-' + file + '.png'), animations: 'disabled' })
}

async function open(page, studentName, number) {
  await opener(page).click()
  const form = dialog(page)
  if (studentName !== undefined) await name(form).fill(studentName)
  if (number !== undefined) await seat(form).fill(number)
  return form
}

for (const [width, height] of [[1180, 820], [820, 1180], [390, 844]]) {
  test('新增村民 ' + width + ' 寬，欄位錯誤、關閉回焦、一次入列與只能看', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await enter(page)
    const before = await queuedState(page)
    const form = await open(page)
    await expect(name(form)).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button(form, '關閉')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(submit(form)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(button(form, '關閉')).toBeFocused()
    await name(form).fill(' 測試26 ')
    await seat(form).fill('1')
    await submit(form).click()
    await expect(seat(form)).toHaveAccessibleDescription('這個座號已有村民使用。')
    await expect(seat(form)).toHaveValue('1')
    await expect(name(form)).toHaveValue(' 測試26 ')
    expect(await queuedState(page)).toEqual(before)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await photo(page, width, '座號重複')

    await button(form, '取消').click()
    await expect(opener(page)).toBeFocused()
    await open(page)
    await expect(name(form)).toHaveValue('')
    await button(form, '關閉').click()
    await expect(opener(page)).toBeFocused()
    expect(await queuedState(page)).toEqual(before)

    await open(page, ' 測試26 ', '26')
    await photo(page, width, '表單')
    await form.evaluate(element => {
      const add = element.querySelector('button[type=submit]')
      add.click()
      element.querySelector('form').requestSubmit()
      add.click()
    })
    await expect(form).toHaveCount(0)
    await expect(opener(page)).toBeFocused()
    await expect(card(page, '測試26')).toHaveAccessibleName(/，待送$/)
    await expect(page.locator('.ppt-work-topbar')).toContainText('待送 2')
    const [operation] = expectPair(await queue(page))
    expect(operation).toMatchObject({ type: 'student.add', payload: { name: '測試26', seat_number: 26 } })
    expect(Object.keys(operation.payload).sort()).toEqual(['name', 'seat_number', 'student_id'])
    expect(operation.payload.student_id).not.toBe(operation.op_id)
    expect(operation.expect).toBeUndefined()
    await card(page, '測試26').scrollIntoViewIfNeeded()
    await photo(page, width, '暫列')

    await notifyPolicy(page, { classSummary: { status: 'archived' }, classSummaryRev: 8 })
    await expect(opener(page)).toBeDisabled()
    await expect(page.locator('.ppt-plaza')).toContainText('這個班已封存，不能再記')
    await opener(page).scrollIntoViewIfNeeded()
    await page.keyboard.press('Enter')
    await expect(form).toHaveCount(0)
    await photo(page, width, '只能看')
  })
}

test('欄位上下界與小隊鍵，轉出座號可用，在家自學與待送座號占用', async ({ page }) => {
  await enter(page, { rows: [
    student(1, { enrollment_status: 'transferred' }), student(2, { enrollment_status: 'home_study' }),
    row('group', { group_key: 'F' }, { name: '測試空隊01' }, 2),
  ] })
  const form = await open(page)
  const before = await queuedState(page)
  for (const badName of ['', '   ', '測'.repeat(101)]) {
    await name(form).fill(badName)
    await seat(form).fill('1')
    await submit(form).click()
    await expect(name(form)).toHaveAttribute('aria-invalid', 'true')
    await expect(name(form)).toHaveValue(badName)
  }
  await name(form).fill('測')
  for (const badSeat of ['', 'x', '1.2', '0', '1000', '1e2', ' 1']) {
    await seat(form).fill(badSeat)
    await submit(form).click()
    await expect(seat(form)).toHaveAccessibleDescription('座號須為 1 至 999 的整數。')
    await expect(seat(form)).toHaveValue(badSeat)
  }
  await seat(form).fill('2')
  await submit(form).click()
  await expect(seat(form)).toHaveAccessibleDescription('這個座號已有村民使用。')
  expect(await queuedState(page)).toEqual(before)
  await seat(form).fill('1')
  await form.getByLabel('所屬小隊').selectOption({ label: '測試空隊01' })
  await submit(form).click()
  await expect(form).toHaveCount(0)
  await expect(page.getByText('測試空隊01', { exact: true })).toBeVisible()
  await open(page, '測'.repeat(100), '1')
  await submit(form).click()
  await expect(seat(form)).toHaveAccessibleDescription('這個座號已有村民使用。')
  await seat(form).fill('999')
  await submit(form).click()
  await expect(form).toHaveCount(0)
  const operations = await queue(page)
  expect(operations).toHaveLength(4)
  const [first] = expectPair(operations.slice(0, 2))
  const [second] = expectPair(operations.slice(2))
  expect([first.payload, second.payload]).toEqual([
    { student_id: expect.any(String), name: '測', seat_number: 1, group_key: 'F' },
    { student_id: expect.any(String), name: '測'.repeat(100), seat_number: 999 },
  ])
})

test('同份本機兩頁只新增一筆，輸家欄位保留', async ({ page, context }) => {
  await enter(page)
  const other = await context.newPage()
  await enter(other)
  const forms = await Promise.all([open(page, '測試26', '26'), open(other, '測試27', '26')])
  await Promise.all(forms.map(form => submit(form).click()))
  await expect.poll(async () => await forms[0].count() + await forms[1].count()).toBe(1)
  const loser = await forms[0].count() ? forms[0] : forms[1]
  await expect(seat(loser)).toHaveAccessibleDescription('這個座號已有村民使用。')
  await expect(seat(loser)).toHaveValue('26')
  expectPair(await queue(page))
})

for (const [label, patch, reason] of [
  ['未建成', { notCreated: true }, '這個班沒有建成，不能再記'],
  ['已封存', { classSummary: { status: 'archived' }, classSummaryRev: 8 }, '這個班已封存，不能再記'],
]) {
  test(label + '的通知已到或未到時都保留輸入、停用入口且零入列', async ({ page }) => {
    await enter(page)
    const before = await queuedState(page)
    const form = await open(page, '測試26', '26')
    await storage(page, 'classState', 'put', undefined, { ...await readState(page), ...patch })
    await expect(submit(form)).toBeEnabled()
    await submit(form).click()
    await expect(form.getByText(reason, { exact: true })).toBeVisible()
    await notifyPolicy(page, patch)
    await expect(submit(form)).toBeDisabled()
    await expect(name(form)).toHaveValue('測試26')
    await expect(seat(form)).toHaveValue('26')
    await button(form, '取消').click()
    await expect(opener(page)).toBeDisabled()
    await expect(card(page, '測試01')).toBeVisible()
    expect(await queuedState(page)).toEqual(before)
  })
}

test('舊代次表單在尚未收到清除通知時無法入列', async ({ page }) => {
  await enter(page)
  const form = await open(page, '測試26', '26')
  const before = await queuedState(page)
  await storage(page, 'classState', 'put', undefined, { ...await readState(page), clearGeneration: 1 })
  await submit(form).click()
  await expect(form.getByText('送出失敗，請再試一次。')).toBeVisible()
  expect(await queuedState(page)).toEqual(before)
  await expect(name(form)).toHaveValue('測試26')
})

test('同帳新工作階段即使舊窗仍開也不能新增，切班立即關掉舊窗', async ({ page }) => {
  await enter(page)
  const form = await open(page, '測試26', '26')
  const before = await queuedState(page)
  const login = await storage(page, 'localLogin', 'get', 'current')
  await storage(page, 'localLogin', 'put', 'current', { ...login, workspaceId: 'test-reopened-workspace' })
  await submit(form).click()
  await expect(form.getByText('送出失敗，請再試一次。')).toBeVisible()
  expect(await queuedState(page)).toEqual(before)
  await page.evaluate(() => window.__pptTest.shell.switchClass())
  await expect(form).toHaveCount(0)
  expect(await queuedState(page)).toEqual(before)
})

test('正在封存、已封存待解封與等待補讀三種狀態皆停新增', async ({ page }) => {
  await enter(page)
  const form = await open(page, '測試26', '26')
  const [archive] = await page.evaluate(() => window.__pptTest.connection.pending([
    { type: 'class.set_status', payload: { status: 'archived' }, expect: { rev: 99 } },
  ]))
  await expect(form.getByText('正在封存，暫時不能再記')).toBeVisible()
  await expect(submit(form)).toBeDisabled()
  await notifyPolicy(page, { classSummary: { status: 'archived' }, classSummaryRev: 2 })
  await page.evaluate(id => window.__pptTest.connection.discardPending(id), archive)
  const [activeOp] = await page.evaluate(() => window.__pptTest.connection.pending([
    { type: 'class.set_status', payload: { status: 'active' }, expect: { rev: 99 } },
  ]))
  await expect(form.getByText('這個班已封存，不能再記')).toBeVisible()
  await expect(submit(form)).toBeDisabled()
  await notifyPolicy(page, { classSummary: { status: 'active' }, classSummaryRev: 3 })
  await expect(form.getByText('班級資料更新中，請稍候')).toBeVisible()
  await expect(submit(form)).toBeDisabled()
  await expect(name(form)).toHaveValue('測試26')
  await expect(seat(form)).toHaveValue('26')
  await page.evaluate(id => window.__pptTest.connection.discardPending(id), activeOp)
  await expect(submit(form)).toBeEnabled()
  expect(await queue(page)).toEqual([])
})

const addedRows = ({ op_id, payload: { student_id, name, seat_number } }) => [
  row('student', { student_id }, { name, seat_number, group_key: null, enrollment_status: 'enrolled' }),
  row('account', { student_id }, { balance: 0, total_earned: 0 }),
].map(item => ({ ...item, basis_rev: 1, prev_rev: 0, prev_basis_rev: 0, last_op_id: op_id }))
const classRead = (rows = [], class_seq = 1) => ({
  class_seq, rows: [row('class', { class_id: active.class_id }, active.value), ...rows],
  legacy_effects: [], payroll: [], agent_batches: [], transactions: { items: [], next: null }, operations: { items: [], next: null },
})
const committedAt = '2026-12-02T00:00:00Z'
function setOnline(value) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value })
  window.dispatchEvent(new Event(value ? 'online' : 'offline'))
}

const accepted = op => ({
  class_seq: 2, server_time: committedAt, receipts: [{
    op_id: op.op_id, status: 'committed', code: 'OK', replayed: false, class_seq: 2, committed_at: committedAt,
    changes: addedRows(op), warnings: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
  }],
})
const rejected = op => ({
  ...accepted(op).receipts[0], status: 'rejected', code: 'INVALID_PAYLOAD', class_seq: null, committed_at: null, changes: [],
})

function avatarReceipt(previous, op) {
  const { student_id, avatar } = op.payload
  return {
    ...previous, op_id: op.op_id, class_seq: previous.class_seq + 1,
    changes: [{ ...row('student', { student_id }, { avatar }, 2),
      basis_rev: 2, prev_rev: 1, prev_basis_rev: 1, last_op_id: op.op_id }],
  }
}

function settlePair([add, avatar], committed = true) {
  const result = accepted(add)
  if (avatar) {
    result.receipts.push(committed ? avatarReceipt(result.receipts[0], avatar) : {
      ...rejected(avatar), code: 'NOT_FOUND',
    })
    if (committed) result.class_seq++
  }
  if (!committed) result.receipts[0] = rejected(add)
  return result
}

async function enterOnline(page) {
  await boot(page)
  await signIn(page)
  await cardButton(page, active.value.alias).click()
  await button(page.getByRole('banner'), '進入小鎮').click()
}

test('離線建班可先新增村民，復線用原信封依建班與新增順序送出', async ({ page, context }) => {
  const received = []
  let village
  let offline = false
  await intercept(context, async ({ route, path, body }) => {
    if (path.endsWith('/read/classes')) {
      await route.fulfill({ json: { classes: village ? [village] : [] } })
    } else if (/\/read\/(state|changes)$/.test(path) && village) {
      const snapshot = { class_seq: 1, rows: [row('class', { class_id: village.class_id }, village.value)],
        legacy_effects: [], payroll: [], agent_batches: [] }
      const full = path.endsWith('/state')
      await route.fulfill({ json: { ...snapshot,
        transactions: full ? { items: [], next: null } : [], operations: full ? { items: [], next: null } : [],
        ...(!full && { full: false }),
      } })
    } else if (path.endsWith('/ops')) {
      if (offline) {
        await route.abort('internetdisconnected')
        return true
      }
      received.push(body)
      const [op] = body.ops
      if (op.type === 'class.create') {
        const { name, teacher_name, school_year } = op.payload
        village = { class_id: body.class_id, class_seq: 1, rev: 1, last_export_at: null,
          value: { name, teacher_name, school_year, status: 'active' } }
        const result = accepted(op)
        result.class_seq = 1
        Object.assign(result.receipts[0], { class_seq: 1, changes: [{
          ...row('class', { class_id: body.class_id }, village.value), prev_rev: 0, prev_basis_rev: 0, basis_rev: 1, last_op_id: op.op_id,
        }] })
        await route.fulfill({ json: result })
      } else await route.fulfill({ json: settlePair(body.ops) })
    } else return false
    return true
  })
  await boot(page)
  await signIn(page)
  await expect(page.getByText('還沒有村莊')).toBeVisible()
  offline = true
  await page.evaluate(setOnline, false)
  await button(page, '＋ 建立新村莊').click()
  const create = page.getByRole('dialog', { name: '建立新村莊', exact: true })
  await create.getByLabel('班級名稱', { exact: true }).fill('測試離線班')
  await create.getByLabel('預設村民人數', { exact: true }).fill('1')
  await button(create, '建立村莊').click()
  await cardButton(page, '測試離線班').click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  await submit(await open(page, '測試26', '26')).click()
  await expect(card(page, '測試26')).toHaveAccessibleName(/，待送$/)
  const queued = await queue(page)
  expect(queued[0].type).toBe('class.create')
  const [add, avatar] = expectPair(queued.slice(1))
  expect(received).toEqual([])
  offline = false
  await page.evaluate(setOnline, true)
  await expect.poll(() => received.flatMap(envelope => envelope.ops.map(op => op.op_id))).toEqual(queued.map(op => op.op_id))
  expect(received).toHaveLength(2)
  await expect.poll(() => queue(page)).toEqual([])
  const changes = (await storage(page, 'confirmedRows', 'getAll')).filter(row => row.key.student_id === add.payload.student_id)
  expect(changes.map(row => row.entity).sort()).toEqual(['account', 'student'])
  expect(changes.find(row => row.entity === 'student')).toMatchObject({ value: { avatar: avatar.payload.avatar }, last_op_id: avatar.op_id })
  expect(changes.find(row => row.entity === 'account')).toMatchObject({ value: { balance: 0 }, last_op_id: add.op_id })
})

test('離線入列，先失去回應再重整，重送原信封且確認列只有一組', async ({ page, context }) => {
  let attempts = 0
  let recovered = false
  let offline = false
  const calls = await intercept(context, async ({ route, path, body }) => {
    if (path.endsWith('/read/state')) {
      await route.fulfill({ json: classRead() })
      return true
    }
    if (!path.endsWith('/ops')) return false
    if (offline) {
      await route.abort('internetdisconnected')
      return true
    }
    attempts++
    if (!recovered) await route.abort('internetdisconnected')
    else await route.fulfill({ json: settlePair(body.ops) })
    return true
  })
  await enterOnline(page)
  await saveTestPin(page)
  const pinBefore = await Promise.all(['deviceSettings', 'accountSettings'].map(store => storage(page, store, 'getAll')))
  const pinCalls = calls.filter(call => /\/auth\/(logout|pin)$/.test(call.path))
  offline = true
  await page.evaluate(setOnline, false)
  await context.setOffline(true)
  const form = await open(page, '測試26', '26')
  const beforeLogin = await storage(page, 'localLogin', 'get', 'current')
  await submit(form).click()
  await expect(card(page, '測試26')).toHaveAccessibleName(/，待送$/)
  const original = expectPair(await queue(page))
  expect(attempts).toBe(0)
  await expect(button(pinHeader(page), '已解鎖')).toBeVisible()
  await context.setOffline(false)
  offline = false
  await page.evaluate(setOnline, true)
  await expect.poll(() => attempts).toBeGreaterThan(0)
  expect((await queue(page)).map(op => op.op_id)).toEqual(original.map(op => op.op_id))
  await page.clock.setFixedTime(new Date('2026-12-02T00:01:00Z'))
  recovered = true
  await page.reload()
  await expect.poll(() => storage(page, 'queuedOps', 'getAll')).toEqual([])
  const envelopes = calls.filter(call => call.path.endsWith('/ops')).map(call => call.body)
  expect(envelopes.length).toBeGreaterThanOrEqual(2)
  for (const envelope of envelopes) expect(envelope).toEqual(envelopes[0])
  const [op, avatar] = envelopes[0].ops
  expect(envelopes[0].ops.map(item => item.op_id)).toEqual(original.map(item => item.op_id))
  const confirmed = await storage(page, 'confirmedRows', 'getAll')
  const own = confirmed.filter(item => item.key.student_id === op.payload.student_id)
  expect(own.map(item => item.entity).sort()).toEqual(['account', 'student'])
  for (const item of addedRows(op)) {
    const isStudent = item.entity === 'student'
    expect(own.find(row => row.entity === item.entity)).toMatchObject({
      key: item.key, value: { ...item.value, ...(isStudent && { avatar: avatar.payload.avatar }) },
      last_op_id: isStudent ? avatar.op_id : op.op_id,
    })
  }
  expect(await storage(page, 'localLogin', 'get', 'current')).toEqual(beforeLogin)
  expect(await Promise.all(['deviceSettings', 'accountSettings'].map(store => storage(page, store, 'getAll')))).toEqual(pinBefore)
  expect(calls.filter(call => /\/auth\/(logout|pin)$/.test(call.path))).toEqual(pinCalls)
})

for (const sameAccount of [true, false]) {
  test('原 OP-04 晚到收據與' + (sameAccount ? '同帳新工作階段隔離並用原信封接續' : '異帳同班隔離'), async ({ page, context }) => {
    const sent = Promise.withResolvers()
    const release = Promise.withResolvers()
    const returned = Promise.withResolvers()
    let logins = 0
    const calls = await intercept(context, async ({ route, path, auth, body }) => {
      if (path.endsWith('/login')) {
        const login = logins++ === 0 ? response() : sameAccount ? response(teacher, renewedToken) : response(secondTeacher, secondToken)
        await route.fulfill({ json: login })
      } else if (path.endsWith('/logout')) {
        await route.fulfill({ json: { ok: true } })
      } else if (path.endsWith('/read/classes')) {
        await route.fulfill({ json: { classes: [active] } })
      } else if (path.endsWith('/read/state')) {
        await route.fulfill({ json: classRead() })
      } else if (path.endsWith('/ops')) {
        if (auth === token) {
          sent.resolve(body)
          await release.promise
          await route.fulfill({ json: settlePair(body.ops) })
          returned.resolve()
        } else {
          await route.fulfill({ json: settlePair(body.ops) })
        }
      } else return false
      return true
    })
    try {
      await enterOnline(page)
      const originalLogin = await storage(page, 'localLogin', 'get', 'current')
      await submit(await open(page, '測試26', '26')).click()
      const original = await sent.promise
      expectPair(original.ops)
      await expect(card(page, '測試26')).toBeVisible()
      await revealWorkFunctions(page)
      await button(pinHeader(page), '村莊設定').click()
      const settings = page.getByRole('dialog', { name: '村莊設定', exact: true })
      await settings.getByRole('tab', { name: '雲端同步', exact: true }).click()
      await button(settings, '登出').click()
      await expect(button(page, '登入')).toBeVisible()
      expect((await queue(page)).map(op => op.op_id)).toEqual(original.ops.map(op => op.op_id))
      release.resolve()
      await returned.promise
      expect((await queue(page)).map(op => op.op_id)).toEqual(original.ops.map(op => op.op_id))
      expect((await storage(page, 'confirmedRows', 'getAll')).filter(row => original.ops.some(op => row.last_op_id === op.op_id))).toEqual([])
      await page.getByLabel('老師名稱', { exact: true }).fill(sameAccount ? teacher.name : secondTeacher.name)
      await password(page).fill('測試01')
      await button(page, '登入').click()
      await cardButton(page, active.value.alias).click()
      await button(page.getByRole('banner'), '進入小鎮').click()
      const currentLogin = await storage(page, 'localLogin', 'get', 'current')
      expect(currentLogin.workspaceId).not.toBe(originalLogin.workspaceId)
      if (sameAccount) {
        await expect(card(page, '測試26')).toBeVisible()
        await expect.poll(() => queue(page)).toEqual([])
        expect(calls.filter(call => call.auth === renewedToken && call.path.endsWith('/ops')).map(call => call.body))
          .toEqual([original])
      } else {
        await expect(opener(page)).toBeEnabled()
        await expect(card(page, '測試26')).toHaveCount(0)
        expect((await queue(page)).map(op => op.op_id)).toEqual(original.ops.map(op => op.op_id))
        expect(calls.filter(call => call.auth === secondToken && call.path.endsWith('/ops'))).toEqual([])
      }
      expect(calls.filter(call => call.path.endsWith('/logout'))).toHaveLength(1)
    } finally {
      release.resolve()
    }
  })
}

for (const committed of [true, false]) {
  test('清除先提交，晚到的新增' + (committed ? '成立' : '拒收') + '收據不能復活原資料', async ({ page, context }) => {
    const sent = Promise.withResolvers()
    const release = Promise.withResolvers()
    const replied = Promise.withResolvers()
    let serverRows = []
    const calls = await intercept(context, async ({ route, path, body }) => {
      if (path.endsWith('/read/state')) {
        await route.fulfill({ json: classRead(serverRows, serverRows.length ? 3 : 1) })
        return true
      }
      if (!path.endsWith('/ops')) return false
      const [op] = body.ops
      sent.resolve(op)
      await release.promise
      const result = settlePair(body.ops, committed)
      if (committed) {
        serverRows = addedRows(op)
        const updated = result.receipts[1]?.changes[0]
        if (updated) serverRows[0] = { ...updated, value: { ...serverRows[0].value, ...updated.value } }
      }
      try { await route.fulfill({ json: result }) } finally { replied.resolve() }
      return true
    })
    try {
      await enterOnline(page)
      const form = await open(page, '測試26', '26')
      await submit(form).click()
      await expect(card(page, '測試26')).toHaveAccessibleName(/，待送$/)
      expect((await sent.promise).type).toBe('student.add')
      await revealWorkFunctions(page)
      await button(page.locator('.ppt-work-topbar'), '村莊設定').click()
      await button(page.getByRole('tabpanel', { name: '一般設定' }), '清除此班級本地資料').click()
      await button(page.getByRole('alertdialog'), '清除').click()
      await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeFocused()
      release.resolve()
      await replied.promise
      for (const store of ['confirmedRows', 'queuedOps', 'queuedTargets', 'needsAttention']) {
        expect(await storage(page, store, 'getAll')).toEqual([])
      }
      expect(calls.filter(call => call.path.endsWith('/ops'))).toHaveLength(1)
      expect(calls.filter(call => call.path.endsWith('/read/changes'))).toEqual([])
      await cardButton(page, active.value.alias).click()
      await button(page.getByRole('banner'), '進入小鎮').click()
      await expect(opener(page)).toBeEnabled()
      await expect(card(page, '測試26')).toHaveCount(committed ? 1 : 0)
      expect(calls.filter(call => call.path.endsWith('/ops'))).toHaveLength(1)
    } finally {
      release.resolve()
    }
  })
}

test('同碼拒收依確認名冊顯示座號原因，可逐筆與批次結案', async ({ page }) => {
  await enter(page)
  const input = (type, payload) => ({ type, payload, code: 'INVALID_PAYLOAD', reason: 'INVALID_PAYLOAD', programmerError: true })
  await page.evaluate(records => window.__pptTest.connection.records(records), [
    { ...input('student.add', { student_id: 'loser-1', name: '測試26', seat_number: 26 }), rosterRequiredSeq: 8 },
    input('student.add', { student_id: 'loser-2', name: '測試27', seat_number: 27 }),
    input('points.adjust', { student_id: 'loser-3', amount: 3 }),
  ])
  await deliveryDetails(page).click()
  const panel = page.getByRole('dialog', { name: '連線與待送', exact: true })
  const item = panel.locator('article').filter({ hasText: '26 測試26' })
  await expect(item.getByText('程式問題：這一筆送不出去，請回報維護者')).toBeVisible()
  await expect(item.getByText('給維護者的回報碼')).toBeVisible()
  await page.evaluate(() => window.__pptTest.connection.confirmed([{
    entity: 'student', key: { student_id: 'winner' }, rev: 1,
    value: { name: '測試28', seat_number: 26, enrollment_status: 'home_study', group_key: null },
  }]))
  await expect(item.getByText('程式問題：這一筆送不出去，請回報維護者')).toBeVisible()
  await notifyPolicy(page, { readSyncedSeq: 8, seenSeq: 8 })
  await expect(item.getByText('座號 26 已有村民使用，測試26 沒有新增。')).toBeVisible()
  await expect(item.getByText('給維護者的回報碼')).toHaveCount(0)
  await expect(item.getByRole('button')).toHaveText(['知道了'])
  await button(item, '知道了').click()
  await expect(panel.getByRole('heading', { name: '需要處理 2 則' })).toBeVisible()
  await expect(panel.getByText('程式問題：這一筆送不出去，請回報維護者')).toHaveCount(2)
  await button(panel, '全部知道了').click()
  await expect(panel.getByRole('heading', { name: /^需要處理/ })).toHaveCount(0)
  expect(await queue(page)).toEqual([])
})

test('拒收先結案到需要處理，清除後才回的名冊補讀不能復活資料', async ({ page, context }) => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const delivered = Promise.withResolvers()
  let operation
  await intercept(context, async ({ route, path, body }) => {
    if (path.endsWith('/read/state') && !operation) {
      await route.fulfill({ json: classRead() })
    } else if (path.endsWith('/ops')) {
      operation = body.ops
      await route.fulfill({ json: settlePair(operation, false) })
    } else if (path.endsWith('/read/changes') && operation) {
      started.resolve()
      await release.promise
      const occupant = row('student', { student_id: 'other-device-student' }, { name: '測試27', seat_number: 26, enrollment_status: 'enrolled' })
      const snapshot = classRead([occupant], 2)
      try {
        await route.fulfill({ json: { ...snapshot, full: false, transactions: [], operations: [] } })
      } finally { delivered.resolve() }
    } else return false
    return true
  })
  try {
    await enterOnline(page)
    await submit(await open(page, '測試26', '26')).click()
    await started.promise
    await expect.poll(() => storage(page, 'needsAttention', 'getAll')).toEqual(expect.arrayContaining(operation.map(op => expect.objectContaining({ op_id: op.op_id }))))
    expect((await storage(page, 'needsAttention', 'getAll'))).toHaveLength(2)
    await expect(card(page, '測試26')).toHaveCount(0)
    await revealWorkFunctions(page)
    await button(pinHeader(page), '村莊設定').click()
    await button(page.getByRole('tabpanel', { name: '一般設定' }), '清除此班級本地資料').click()
    await button(page.getByRole('alertdialog'), '清除').click()
    await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeFocused()
    release.resolve()
    await delivered.promise
    await page.evaluate(() => window.__pptTest.v33.refresh())
    await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeFocused()
    for (const store of ['confirmedRows', 'queuedOps', 'queuedTargets', 'needsAttention']) {
      expect(await storage(page, store, 'getAll')).toEqual([])
    }
  } finally {
    release.resolve()
  }
})

test('普通示範結算新增兩列、保留測試待送且重新開啟後無後端請求', async ({ page }) => {
  const calls = []
  await page.route('**/api/v2/**', route => { calls.push(route.request().url()); return route.abort() })
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(async () => {
    await window.__pptTest.demoClass.createPending(1)
    window.__pptTest.shell.navigate('work')
  })
  const form = await open(page, '測試88', '88')
  const login = await storage(page, 'localLogin', 'get', 'current')
  await submit(form).click()
  await expect(card(page, '測試88')).toBeVisible()
  await expect(card(page, '測試88')).not.toHaveAccessibleName(/，待送$/)
  expect((await queue(page)).map(operation => operation.type)).toEqual(['測試用操作'])
  const confirmed = await storage(page, 'confirmedRows', 'getAll')
  const citizen = confirmed.find(row => row.entity === 'student' && row.value?.name === '測試88')
  expect(citizen).toMatchObject({ value: { seat_number: 88, group_key: null } })
  const account = confirmed.find(row => row.entity === 'account' && row.key.student_id === citizen.key.student_id)
  expect(account).toMatchObject({ value: { balance: 0, total_earned: 0 } })
  expect(account.last_op_id).not.toBe(citizen.last_op_id)
  expect(citizen.rev).toBe(account.rev + 1)
  expect(validAvatar(citizen.value.avatar)).toBeTruthy()
  expect(await storage(page, 'localLogin', 'get', 'current')).toEqual(login)
  await page.reload()
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(card(page, '測試88')).toHaveCount(1)
  await button(page, '回到小鎮地圖').click()
  await back(page).click()
  await cardButton(page, '測試班').click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  await expect(card(page, '測試88')).toHaveCount(1)
  await revealWorkFunctions(page)
  await button(pinHeader(page), '村莊設定').click()
  await button(page.getByRole('tabpanel', { name: '一般設定' }), '清除此班級本地資料').click()
  await button(page.getByRole('alertdialog'), '清除').click()
  await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeFocused()
  await page.reload()
  await expect(page.getByRole('heading', { name: '選擇村莊' })).toBeVisible()
  expect(await storage(page, 'confirmedRows', 'getAll')).toEqual([])
  expect(await queue(page)).toEqual([])
  expect(calls).toEqual([])
})

test('普通示範建新班後可新增並結算，新增只寫入該班', async ({ page }) => {
  const calls = []
  await page.route('**/api/v2/**', route => { calls.push(route.request().url()); return route.abort() })
  await boot(page, '?demo=1')
  await back(page).click()
  await button(page, '＋ 建立新村莊').click()
  const create = page.getByRole('dialog', { name: '建立新村莊' })
  await create.getByLabel('班級名稱').fill('測試班13')
  await create.getByLabel('預設村民人數').fill('1')
  await button(create, '建立村莊').click()
  await expect.poll(async () => (await queue(page)).filter(op => op.type === 'class.create')).toEqual([])
  await cardButton(page, '測試班13').click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  const form = await open(page, '測試26', '26')
  await submit(form).click()
  await expect(card(page, '測試26')).toBeVisible()
  await expect(card(page, '測試26')).not.toHaveAccessibleName(/待送/)
  const rows = (await storage(page, 'confirmedRows', 'getAll')).filter(item => item.value?.name === '測試26')
  expect(rows).toHaveLength(1)
  expect(rows[0].classId).not.toBe(DEMO_SCOPE.classId)
  expect(await queue(page)).toEqual([])
  expect(calls).toEqual([])
})
