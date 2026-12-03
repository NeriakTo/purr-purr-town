import process from 'node:process'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { button, DEMO_SCOPE, enter, FIRST, openCard, passport, queue, row, SECOND, student, tab } from './passport-fixture.js'
import { storage } from './teacher-entry-fixture.js'

const catalog = JSON.parse(readFileSync(new URL('../src/revamp/avatar/avatar-catalog.json', import.meta.url))).avatars
const opener = page => button(passport(page), '更換頭像')
const save = page => button(passport(page), '儲存變更')
const picker = page => passport(page).getByRole('radiogroup', { name: '選擇頭像' })
const option = (page, key) => picker(page).getByRole('radio', { name: new RegExp('^' + catalog.find(item => item.key === key).name + '(?: |$)') })
const edit = async (page, seat = 1) => {
  await openCard(page, seat)
  await tab(page, '編輯資料').click()
}

for (const [width, height, columns] of [[1180, 820, 8], [820, 1180, 6], [390, 844, 4]]) {
  test(width + ' 寬頭像圖庫、鍵盤、取消、一次儲存與只能看', async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    await enter(page, { rows: [student(1, { avatar: 'v2:cat' }), student(2, { avatar: 'v2:fox', enrollment_status: 'home_study' })] })
    await edit(page)
    await expect(picker(page)).toHaveCount(0)
    await opener(page).press('Enter')
    await expect(option(page, 'cat')).toBeFocused()
    await expect(option(page, 'cat')).toContainText('目前頭像')
    await expect(option(page, 'fox')).toBeEnabled()
    await expect(option(page, 'fox')).toContainText('同班已使用')
    const radios = picker(page).getByRole('radio')
    await expect(radios).toHaveCount(50)
    const metrics = await radios.evaluateAll(nodes => nodes.map(node => {
      const { width, height, top } = node.getBoundingClientRect()
      return { width, height, top, font: parseFloat(getComputedStyle(node).fontSize), name: node.textContent.trim() }
    }))
    expect(metrics.filter(row => row.top === metrics[0].top)).toHaveLength(columns)
    expect(metrics.every(({ width, height, font }, i) =>
      width >= 44 && height >= 44 && font >= 12 && metrics[i].name.startsWith(catalog[i].name))).toBe(true)
    const overflow = await picker(page).evaluate(node => {
      const sizes = []
      for (let parent = node; parent; parent = parent.parentElement) sizes.push(parent.scrollWidth - parent.clientWidth)
      return Math.max(...sizes)
    })
    expect(overflow).toBe(0)
    await info.attach('選圖格尺寸', { body: JSON.stringify(metrics), contentType: 'application/json' })
    await page.keyboard.press('ArrowRight')
    await expect(option(page, 'cat')).not.toBeFocused()
    await page.keyboard.press('Space')
    await page.keyboard.press('Tab')
    await expect(button(passport(page), '取消選圖')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(picker(page).getByRole('radio', { checked: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(picker(page)).toHaveCount(0)
    await expect(opener(page)).toBeFocused()
    await opener(page).press('Space')
    await option(page, 'raccoon').click()
    await button(passport(page), '取消選圖').click()
    await expect(opener(page)).toBeFocused()
    await expect(save(page)).toBeDisabled()
    expect((await queue(page)).pending).toEqual([])
    await opener(page).click()
    await option(page, 'raccoon').click()
    await option(page, 'cat').click()
    await expect(save(page)).toBeDisabled()
    await option(page, 'fox').press('Space')
    await expect(option(page, 'fox')).toHaveAttribute('aria-checked', 'true')
    await option(page, 'cat').click()
    await option(page, 'fox').click()
    await expect(option(page, 'fox')).toHaveAttribute('aria-checked', 'true')
    if (process.env.PPT_AVATAR_SHOTS) await page.screenshot({ path: join(process.env.PPT_AVATAR_SHOTS, width + '-護照選圖.png') })
    expect((await queue(page)).pending).toEqual([])
    await save(page).evaluate(node => { node.click(); node.form.requestSubmit(); node.click() })
    await expect(opener(page)).toBeFocused()
    await expect(passport(page).getByText('頭像 · 待送')).toBeVisible()
    expect((await queue(page)).pending).toMatchObject([{ type: 'student.update_profile', payload: { student_id: FIRST, avatar: 'v2:fox' } }])
    expect(((await queue(page)).pending)[0].payload).toEqual({ student_id: FIRST, avatar: 'v2:fox' })
    await opener(page).click()
    await page.evaluate(() => window.__pptTest.passport.lock())
    await expect(opener(page)).toBeDisabled()
    await expect(option(page, 'cat')).toBeDisabled()
    await expect(save(page)).toBeDisabled()
    await expect(passport(page).getByText('這個班沒有建成，不能再記')).toBeVisible()
    await button(passport(page), '取消選圖').click()
  })
}

test('舊頭像及空值可換，同裝置雙頁合併姓名、座號並存入同一張頭像', async ({ page, context }) => {
  const rows = [student(1, { avatar: '🐱' }), student(2, { avatar: null }), student(3, { avatar: 'v2:raccoon', enrollment_status: 'transferred' }),
    student(4, { avatar: 'v2:cat', enrollment_status: 'archived' })]
  const other = await context.newPage()
  await enter(page, { rows })
  await enter(other, { rows })
  await edit(page)
  await edit(other, 2)
  for (const tabPage of [page, other]) {
    await expect(passport(tabPage).getByText('沒有頭像', { exact: true })).toBeVisible()
    await opener(tabPage).click()
    await option(tabPage, 'raccoon').click()
    await passport(tabPage).getByLabel('村民姓名').fill('測試91')
    await passport(tabPage).getByLabel('座號').fill(tabPage === page ? '91' : '92')
  }
  await Promise.all([save(page).click(), save(other).click()])
  await expect.poll(async () => ((await queue(page)).pending).length).toBe(2)
  for (const tabPage of [page, other]) {
    await expect(passport(tabPage).getByText('頭像 · 待送')).toBeVisible()
    await expect(passport(tabPage).getByRole('alert').filter({ hasText: '這個頭像已由同班村民使用。' })).toHaveCount(0)
  }
  expect((await queue(page)).pending.map(op => op.payload)).toEqual(expect.arrayContaining([
    { student_id: FIRST, name: '測試91', seat_number: 91, avatar: 'v2:raccoon' },
    { student_id: SECOND, name: '測試91', seat_number: 92, avatar: 'v2:raccoon' },
  ]))
})

test('普通示範換頭像，確認列於重整後保留，後端零請求', async ({ page }) => {
  const calls = []
  await page.route('**/api/v2/**', route => { calls.push(route.request().url()); return route.abort() })
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await edit(page)
  await opener(page).click()
  const occupied = picker(page).getByRole('radio', { checked: false }).filter({ hasText: '同班已使用' }).first()
  await expect(occupied).toBeEnabled()
  await occupied.click()
  const selected = await picker(page).getByRole('radio', { checked: true }).textContent()
  const key = catalog.find(({ name }) => selected.startsWith(name)).key
  await save(page).click()
  const confirmed = async () => (await storage(page, 'confirmedRows', 'getAll')).find(row => row.key.student_id === FIRST && row.entity === 'student')
  await expect.poll(async () => (await confirmed()).value.avatar).toBe('v2:' + key)
  expect((await queue(page)).pending).toEqual([])
  await page.reload()
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  expect((await confirmed()).value.avatar).toBe('v2:' + key)
  expect(calls).toEqual([])
})

test('50 圖占用時都可選並存檔，村民轉出後移除已使用標示', async ({ page }) => {
  const roster = catalog.map(({ key }, i) => row('student', { student_id: 'test-avatar-' + i }, {
    name: '測試' + (i + 101), seat_number: i + 101, enrollment_status: 'enrolled', avatar: 'v2:' + key,
  }))
  await enter(page, { rows: [student(1, { avatar: null }), ...roster] })
  await edit(page)
  await opener(page).click()
  await expect(picker(page).getByRole('radio')).toHaveCount(50)
  await expect(picker(page).getByRole('radio', { disabled: false }).filter({ hasText: '同班已使用' })).toHaveCount(50)
  await expect(passport(page).getByText('目前沒有可選的頭像')).toHaveCount(0)
  const firstKey = catalog[0].key
  await expect(option(page, firstKey)).toBeFocused()
  await option(page, firstKey).click()
  const name = passport(page).getByLabel('村民姓名')
  await name.fill('測試90')
  await save(page).click()
  await expect.poll(async () => (await queue(page)).pending.length).toBe(1)
  const [op] = (await queue(page)).pending
  expect(op.type).toBe('student.update_profile')
  expect(op.payload).toEqual({ student_id: FIRST, name: '測試90', avatar: 'v2:' + firstKey })
  await opener(page).click()
  const lastOption = option(page, catalog.at(-1).key)
  await expect(lastOption).toContainText('同班已使用')
  const released = { ...roster.at(-1), rev: 2, value: { ...roster.at(-1).value, enrollment_status: 'transferred' } }
  await page.evaluate(member => window.__pptTest.passport.load({ rows: [member] }), released)
  await expect(lastOption).not.toContainText('同班已使用')
})

test('雙頁同一村民舊頭像草稿不覆蓋，明確保留後依前筆操作續送', async ({ page, context }) => {
  const rows = [student(1, { avatar: 'v2:cat' })]
  const other = await context.newPage()
  await enter(page, { rows })
  await enter(other, { rows })
  await Promise.all([edit(page), edit(other)])
  await opener(page).click()
  await option(page, 'raccoon').click()
  await opener(other).click()
  await option(other, 'sheep').click()
  await save(page).click()
  await expect(passport(page).getByText('頭像 · 待送')).toBeVisible()
  await save(other).click()
  await expect(passport(other).getByRole('alert')).toHaveText('資料已更新，請核對變更。')
  await expect(passport(other).getByText('頭像目前為 浣熊')).toBeVisible()
  await expect(option(other, 'sheep')).toHaveAttribute('aria-checked', 'true')
  const [first] = (await queue(page)).pending
  expect((await queue(page)).pending).toHaveLength(1)
  await button(passport(other), '保留我的變更').click()
  await save(other).click()
  await expect(passport(other).getByText('頭像 · 待送')).toBeVisible()
  expect((await queue(page)).pending).toMatchObject([first, { expect: { after_op: first.op_id },
    payload: { student_id: FIRST, avatar: 'v2:sheep' } }])
})

test('未建成狀態先寫入而通知未達時，舊護照表單仍不能入列', async ({ page }) => {
  await enter(page, { rows: [student(1, { avatar: 'v2:cat' })] })
  await edit(page)
  await opener(page).click()
  await option(page, 'raccoon').click()
  await page.evaluate(() => window.__pptTest.passport.lock({ notify: false }))
  await expect(save(page)).toBeEnabled()
  await save(page).click()
  await expect(passport(page).getByRole('alert')).toHaveText('這個班沒有建成，不能再記')
  expect((await queue(page)).pending).toEqual([])
  await expect(option(page, 'raccoon')).toHaveAttribute('aria-checked', 'true')
})

test('護照已開時鎖住封存中、已封存及解封補讀，取消選圖仍能操作', async ({ page }) => {
  await enter(page, { rows: [student(1, { avatar: 'v2:cat' })] })
  await edit(page)
  await opener(page).click()
  await option(page, 'raccoon').click()
  const setState = state => page.evaluate(s => window.__pptTest.studentMode.setClassState(s), state)
  const statusOp = async status => (await page.evaluate(value => window.__pptTest.connection.pending([
    { type: 'class.set_status', payload: { status: value }, expect: { rev: 2 } },
  ]), status))[0]
  const discard = id => page.evaluate(opId => window.__pptTest.connection.discardPending(opId), id)
  const archive = await statusOp('archived')
  const readOnly = async (text, id) => {
    await expect(passport(page).getByRole('status').filter({ hasText: text })).toBeVisible()
    await expect(opener(page)).toBeDisabled()
    await expect(option(page, 'raccoon')).toBeDisabled()
    await expect(save(page)).toBeDisabled()
    expect((await queue(page)).pending.map(op => op.op_id)).toEqual([id])
  }
  await readOnly('正在封存，暫時不能再記', archive)
  await setState({ classSummary: { status: 'archived' }, classSummaryRev: 2 })
  await readOnly('這個班已封存，不能再記', archive)
  await discard(archive)
  const unarchive = await statusOp('active')
  await setState({ classSummary: { status: 'active' }, classSummaryRev: 3 })
  await readOnly('班級資料更新中，請稍候', unarchive)
  await button(passport(page), '取消選圖').click()
  await expect(picker(page)).toHaveCount(0)
  await discard(unarchive)
  await expect(opener(page)).toBeEnabled()
  expect((await queue(page)).pending).toEqual([])
})

for (const change of ['清除代次', '同帳新登入', '異帳同班', '同工作階段續期']) {
  test('護照草稿交易核對' + change, async ({ page }) => {
    await enter(page, { rows: [student(1, { avatar: 'v2:cat' })] })
    await edit(page)
    await opener(page).click()
    await option(page, 'raccoon').click()
    const login = await storage(page, 'localLogin', 'get', 'current')
    const keys = [DEMO_SCOPE.accountId, DEMO_SCOPE.classId]
    if (change === '清除代次') {
      const state = await storage(page, 'classState', 'get', keys)
      await storage(page, 'classState', 'put', undefined, { ...state, clearGeneration: (state.clearGeneration ?? 0) + 1 })
    } else {
      const patch = change === '同帳新登入' ? { workspaceId: 'test-new-workspace' }
        : change === '異帳同班' ? { accountId: 'test-other-account' }
          : { expiresAt: new Date(Date.parse(login.expiresAt) + 60_000).toISOString() }
      await storage(page, 'localLogin', 'put', 'current', { ...login, ...patch })
    }
    await save(page).click()
    if (change === '同工作階段續期') {
      await expect(opener(page)).toBeFocused()
      expect((await queue(page)).pending).toMatchObject([{ payload: { avatar: 'v2:raccoon' } }])
    } else {
      await expect(save(page)).toBeDisabled()
      expect(await storage(page, 'queuedOps', 'getAll')).toEqual([])
      await expect(opener(page)).not.toBeFocused()
      await page.evaluate(() => window.__pptTest.shell.switchClass())
      await expect(passport(page)).toHaveCount(0)
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).not.toBe('更換頭像')
    }
  })
}
