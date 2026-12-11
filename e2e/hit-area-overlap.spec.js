import { appendFile } from 'node:fs/promises'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { inspectHitAreas } from './appearance-hit-area.js'
import { openClassroomPassport, openStudentCheckin, startCheckin } from './classroom-fixture.js'
import { skipDefaultDemoTasks } from './demo-fixture.js'
import { openCard, passport, tab } from './passport-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const sizes = [[1920, 1080], [1440, 900], [1180, 820], [820, 1180]]
const button = (page, name) => page.getByRole('button', { name, exact: true })
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true })
const taskName = '量測用任務'
const seating = {
  rows: 6, cols: 8, view: 'teacher', seats: { '0_0': studentIdOf(1) },
  objects: { '0_2': 'door' }, custom_objects: [
    { id: 'obj_book', label: '測試書櫃', icon: '📚' },
    { id: 'obj_box', label: '測試收納箱', icon: '📦' },
  ],
}

async function enter(page, width, height, value) {
  await page.setViewportSize({ width, height })
  await skipDefaultDemoTasks(page)
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
  await page.evaluate(async ({ scope, value }) => {
    const { board, demoClass, shell, workPage } = window.__pptTest
    await demoClass.enter()
    if (value) await board.loadConfirmed({
      rows: [{ entity: 'seating', key: { class_id: scope.classId }, rev: 1, value }],
    })
    else await workPage.seedTodayTasks([{ title: '量測用任務' }])
    shell.navigate('work')
  }, { scope: DEMO_SCOPE, value })
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
}

async function check(page, name, width) {
  const { overlap, outside } = await page.evaluate(inspectHitAreas)
  if (process.env.PPT_HIT_AREA_REPORT) {
    const entries = [
      ...overlap.map(row => [row.element, '相交', row.other]),
      ...outside.map(row => [row.element, '超出容器', row.other]),
    ].map(row => [name, width, ...row].join('\t')).join('\n')
    if (entries) await appendFile(process.env.PPT_HIT_AREA_REPORT, entries + '\n')
  }
  expect.soft(overlap, name + ' 可點範圍相交').toEqual([])
  expect.soft(outside, name + ' 可點範圍超出容器').toEqual([])
}

async function open(page, code, name) {
  await page.evaluate(code => window.__pptTest.shell.openFunction(code), code)
  const root = dialog(page, name)
  await expect(root).toBeVisible()
  return root
}

for (const [width, height] of sizes) {
  test.describe(width + '×' + height, () => {
    test.describe.configure({ mode: 'parallel' })
    test('工作頁一般、月曆、更多功能與任務選單', async ({ page }) => {
      await enter(page, width, height)
      const card = page.locator('.ppt-today-card').filter({ hasText: taskName })
      await expect(card).toBeVisible()
      await check(page, '班級總覽', width)
      await button(page, '展開月曆').click()
      await expect(dialog(page, '月曆')).toBeVisible()
      await check(page, '村莊日誌月曆', width)
      await button(page, '收起月曆').click()
      await revealWorkFunctions(page)
      await expect(page.locator('.ppt-work-topbar__menu')).toBeVisible()
      await check(page, '更多功能', width)
      await button(page, '更多功能').click()
      await button(card, '更多').click()
      await expect(page.getByRole('menuitem', { name: '編輯' })).toBeVisible()
      await check(page, '任務更多', width)
    })

    test('點收中及點收結果列', async ({ page, context }) => {
      await enter(page, width, height)
      await page.evaluate(() => window.__pptTest.board.loadConfirmed({ rows: [], token: 'a'.repeat(64) }))
      await context.setOffline(true)
      const card = page.locator('.ppt-today-card__body').filter({ hasText: taskName })
      await card.click()
      await expect(page.getByRole('heading', { name: '點收：' + taskName })).toBeVisible()
      await check(page, '點收中', width)
      await button(page, '完成點收').click()
      await expect(page.locator('.ppt-checkin')).toHaveCount(0)
      await card.click()
      await expect(page.locator('.ppt-checkin-result')).toBeVisible()
      await check(page, '點收結果列', width)
    })

    test('村民廣場展開在家自學與轉出封存', async ({ page }) => {
      await enter(page, width, height)
      await page.evaluate(async () => {
        const { plaza } = window.__pptTest
        await plaza.updateStudent(23, { enrollment_status: 'home_study' })
        await plaza.updateStudent(24, { enrollment_status: 'transferred' })
      })
      for (const name of [/^在家自學/, /^轉出與封存/]) {
        const fold = page.getByRole('button', { name })
        await fold.click()
        await expect(fold).toHaveAttribute('aria-expanded', 'true')
        await check(page, '村民廣場 ' + name.source.slice(1), width)
      }
    })

    test('老師點收面板與完成列', async ({ page }) => {
      await page.setViewportSize({ width, height })
      await startCheckin(page, { marked: true })
      await expect(button(page, '完成點收')).toBeInViewport()
      await check(page, '老師點收完成列', width)
    })

    test('學生點收四個操作與退出小框', async ({ page }) => {
      await page.setViewportSize({ width, height })
      await openStudentCheckin(page, { useEntry: true })
      const intents = page.locator('.ppt-student-mode__intents').getByRole('radio')
      await expect(intents).toHaveCount(4)
      for (const choice of await intents.all()) await expect(choice).toBeInViewport()
      await check(page, '學生點收', width)
      await button(page, '退出').click()
      await expect(page.getByRole('alertdialog', { name: '退出學生點收', exact: true })).toBeVisible()
      await check(page, '退出學生點收', width)
    })

    test('護照三分頁與空白存摺', async ({ page }) => {
      await page.setViewportSize({ width, height })
      await openClassroomPassport(page)
      for (const name of ['任務', '存摺與操作', '編輯資料']) {
        await tab(page, name).click()
        await expect(passport(page).getByRole('tabpanel', { name, exact: true })).toBeVisible()
        await check(page, '護照 ' + name, width)
      }
      await button(passport(page), '關閉').click()
      await openCard(page, 2)
      await tab(page, '存摺與操作').click()
      await expect(passport(page).getByText('尚無交易紀錄', { exact: true })).toBeVisible()
      await check(page, '護照 存摺空白', width)
    })

    test('座位表已選物件與自訂物件', async ({ page }) => {
      await enter(page, width, height, seating)
      const root = await open(page, 'seating', '座位表')
      await root.locator('[data-seating-position="0_2"]').click()
      await expect(root.getByRole('toolbar', { name: '已選物件' })).toBeVisible()
      await check(page, '座位表已選物件', width)
      await button(root, '取消').click()
      await root.getByRole('tab', { name: '物件', exact: true }).click()
      const removals = root.getByRole('button', { name: /^移除自訂物件/ })
      await expect(removals).toHaveCount(2)
      await removals.last().scrollIntoViewIfNeeded()
      for (const removal of await removals.all()) await expect(removal).toBeInViewport()
      const measured = await page.evaluate(inspectHitAreas)
      expect(measured.controls.filter(control => control.name.startsWith('移除自訂物件'))).toHaveLength(2)
      await check(page, '座位表自訂物件', width)
    })

    test('村莊設定各分頁', async ({ page }) => {
      await enter(page, width, height)
      const root = await open(page, 'settings', '村莊設定')
      const tabs = root.getByRole('tab')
      await expect(tabs).toHaveCount(8)
      for (const tab of await tabs.all()) {
        await tab.click()
        await expect(tab).toHaveAttribute('aria-selected', 'true')
        await expect(root.getByRole('tabpanel')).toBeVisible()
        await check(page, '村莊設定 ' + (await tab.innerText()).trim(), width)
      }
    })

    for (const [code, name] of [['shop', '橘喵商店'], ['comments', '評語助手'], ['tasks', '任務總覽']]) {
      test(name + '視窗', async ({ page }) => {
        await enter(page, width, height)
        await open(page, code, name)
        await check(page, name, width)
      })
    }

    test('發布表單免交名單收起與展開', async ({ page }) => {
      await enter(page, width, height)
      await page.evaluate(() => window.__pptTest.plaza.updateStudent(7, { exempt_subjects: ['國語'] }))
      await button(page, '發布新任務').click()
      const form = page.locator('.ppt-today-form')
      await form.getByRole('radio', { name: '國語', exact: true }).click()
      const fold = button(form, '不用交 1 人')
      await expect(fold).toHaveAttribute('aria-expanded', 'false')
      await check(page, '發布表單 免交收起', width)
      await fold.click()
      await expect(fold).toHaveAttribute('aria-expanded', 'true')
      await check(page, '發布表單 免交展開', width)
    })

    test('記訂正視窗', async ({ page }) => {
      const { enterCorrectionCheckin, openCorrection, seat } = await import('./correction-checkin-fixture.js')
      await page.setViewportSize({ width, height })
      await enterCorrectionCheckin(page, { homeBefore: [21], rounds: [5], marks: { 7: 'exempt', 15: 'exempt' } })
      const root = await openCorrection(page)
      await expect(button(root, '送出 21 人')).toBeEnabled()
      await expect(seat(root, 5)).toBeDisabled()
      for (const number of [3, 10, 18]) await seat(root, number).click()
      await expect(button(root, '送出 18 人')).toBeInViewport()
      await check(page, '記訂正視窗', width)
    })

    test('老師點收在家自學與免交卡', async ({ page }) => {
      const { checkinCard, enterCorrectionCheckin, openCheckin } = await import('./correction-checkin-fixture.js')
      await page.setViewportSize({ width, height })
      await enterCorrectionCheckin(page, { homeBefore: [21], marks: { 7: 'exempt', 15: 'exempt' } })
      await openCheckin(page)
      const exempt = checkinCard(page, 7)
      await expect(button(exempt, '7號 測試07，免交')).toBeDisabled()
      await exempt.scrollIntoViewIfNeeded()
      await check(page, '老師點收免交卡', width)
      const home = checkinCard(page, 21)
      await expect(button(home, '21號 測試21，在家自學')).toBeDisabled()
      await home.scrollIntoViewIfNeeded()
      await check(page, '老師點收在家自學卡', width)
    })

    test('日期欄位月曆', async ({ page }) => {
      const { calendar, enterDatePage, field, openEdit, openPublish } = await import('./date-field-fixture.js')
      const { openCorrection } = await import('./correction-checkin-fixture.js')
      await enterDatePage(page, { width, height })
      for (const [name, openForm, label] of [
        ['發布', openPublish, '截止日'],
        ['編輯', openEdit, '截止日'],
        ['記訂正', openCorrection, '期限（選填）'],
      ]) {
        const root = await openForm(page)
        const input = field(root, label)
        await input.click()
        await expect(calendar(page)).toBeVisible()
        await check(page, name + ' 日期欄位月曆', width)
        await input.press('Escape')
        if (name === '發布') await button(root, '取消').click()
        else await page.keyboard.press('Escape')
      }
    })
  })
}
