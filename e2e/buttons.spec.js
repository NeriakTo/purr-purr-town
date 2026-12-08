import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { revealWorkFunctions } from './work-menu-fixture.js'
import { enter, openCard, passport, task, DAY } from './passport-fixture.js'
import { controlHitArea } from './appearance-hit-area.js'

const title = '測試作業'
const screenshots = process.env.PPT_BUTTON_SCREENSHOTS
const button = (root, name) => root.getByRole('button', { name, exact: true })

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin
  await page.route('**/*', route => {
    const request = route.request()
    return new URL(request.url()).origin === origin && request.method() === 'GET'
      ? route.continue() : route.abort()
  })
})

const look = locator => locator.evaluate(element => {
  const style = getComputedStyle(element)
  const { width, height } = element.getBoundingClientRect()
  return {
    width, height, radius: style.borderBottomLeftRadius, border: style.borderBottomStyle,
    edge: style.borderBottomColor, shadow: style.boxShadow, color: style.color, face: style.backgroundColor,
    font: parseFloat(style.fontSize), focus: element.matches(':focus-visible'),
    outline: style.outlineStyle, outlineWidth: style.outlineWidth,
    outlineColor: style.outlineColor, outlineOffset: style.outlineOffset,
  }
})

function luminance(color) {
  const [red, green, blue] = color.match(/[\d.]+/g).map(Number).map(value => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return red * 0.2126 + green * 0.7152 + blue * 0.0722
}

function contrast(first, second) {
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b)
  return (light + 0.05) / (dark + 0.05)
}

async function verify(locator, kind, info) {
  await expect(locator).toBeVisible()
  const appearance = await look(locator)
  const ratio = contrast(appearance.color, appearance.face)
  const metrics = { kind, ...appearance, ratio }
  await info.attach(kind, { body: JSON.stringify(metrics), contentType: 'application/json' })
  expect(appearance.width).toBeGreaterThanOrEqual(44)
  expect(appearance.height).toBeGreaterThanOrEqual(44)
  expect(appearance.font).toBeGreaterThanOrEqual(12)
  expect(appearance.radius).toBe('9px')
  expect(ratio).toBeGreaterThanOrEqual(4.5)

  if (kind === '停用') {
    await expect(locator).toBeDisabled()
    expect(appearance.border).toBe('dashed')
    expect(appearance.shadow).toBe('none')
  } else {
    await expect(locator).toBeEnabled()
    expect(appearance.border).toBe('solid')
    expect(appearance.shadow).toMatch(/0px 4px 0px 0px(?:,|$)/)
  }
  if (kind === '主要' || kind === '慎用確認') expect(appearance.color).toBe('rgb(255, 255, 255)')
}

async function verifyTab(page, target) {
  await target.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(target).not.toBeFocused()
  await page.keyboard.press('Tab')
  await expect(target).toBeFocused()
  const appearance = await look(target)
  expect(appearance).toMatchObject({
    focus: true, outline: 'solid', outlineWidth: '2px', outlineOffset: '3px',
  })
  expect(contrast(appearance.outlineColor, 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(3)
  expect(appearance.shadow).toMatch(/0px 4px 0px 0px(?:,|$)/)
}

async function snapshot(page, name) {
  if (!screenshots) return
  const { width } = page.viewportSize()
  await mkdir(screenshots, { recursive: true })
  await page.mouse.move(0, 0)
  await page.screenshot({ path: join(screenshots, `${name}-${width}.png`), animations: 'disabled' })
  if (width === 1180) {
    const gray = await page.addStyleTag({ content: 'html { filter: grayscale(1) }' })
    try {
      await page.screenshot({ path: join(screenshots, `${name}-${width}-灰階.png`), animations: 'disabled' })
    } finally {
      await gray.evaluate(node => node.remove())
    }
  }
}

const assignment = task('button-sample', title, DAY)
const prepare = page => enter(page, { rows: [assignment], effects: [], operations: [] })

for (const width of [1180, 390]) {
  test.describe(`${width} 寬按鈕`, () => {
    test.use({ viewport: { width, height: width === 1180 ? 820 : 844 } })

    // 完成列的摘要改成常駐文字，不再是按鈕；一般按鈕改驗同一畫面頁首的「離開」。
    test('點收的主要、一般和狀態選項', async ({ page }, info) => {
      await enter(page, { rows: [], effects: [], operations: [] })
      await page.evaluate(title => window.__pptTest.workPage.seedTodayTasks([{ title }]), title)
      await page.locator('.ppt-today-card__body').filter({ hasText: title }).click()
      const footer = page.locator('.ppt-checkin-footer')
      const complete = button(footer, '完成點收')
      const leave = button(page.locator('.ppt-checkin-head'), '離開')
      const selected = footer.locator('button[data-ppt-status][aria-pressed="true"]')
      await page.locator('.ppt-checkin-card__mark').first().click()
      await verify(complete, '主要', info)
      await verify(leave, '一般', info)
      await verify(selected, '已選狀態', info)
      const marker = await selected.evaluate(element => {
        const style = getComputedStyle(element, '::after')
        return { width: style.width, height: style.height, content: style.content }
      })
      expect(marker).toEqual({ width: '7px', height: '7px', content: '""' })
      await verifyTab(page, complete)
      await snapshot(page, '點收')
    })

    test('點收結果及復原小框的慎用動作', async ({ page }, info) => {
      await prepare(page)
      await page.evaluate(title => window.__pptTest.checkinResult.show({
        taskId: 'button-sample', title, count: 20,
      }), title)
      const result = page.locator('.ppt-checkin-result')
      const undo = button(result, '復原這次點收')
      await verify(result.getByRole('button', { name: /^展開逐筆/ }), '一般', info)
      await verify(undo, '慎用入口', info)
      await snapshot(page, '點收結果')
      await undo.click()
      const dialog = page.getByRole('alertdialog', { name: '復原這次點收？' })
      const cancel = button(dialog, '取消')
      const confirm = button(dialog, '確認復原')
      await verify(cancel, '一般', info)
      await verify(confirm, '慎用確認', info)
      await verifyTab(page, cancel)
      await snapshot(page, '復原小框')
    })

    test('護照狀態保留文字，其他頁籤和關閉共用外觀', async ({ page }, info) => {
      await prepare(page)
      await openCard(page)
      const dialog = passport(page)
      const row = dialog.locator('[data-task-id="button-sample"]')
      await verify(button(row, '缺交'), '繳交狀態', info)
      await verify(button(dialog, '批次請假'), '一般', info)
      const close = button(dialog, '關閉')
      await verify(close, '共用關閉', info)
      await verifyTab(page, dialog.getByRole('tab', { name: '任務' }))
      await snapshot(page, '護照任務')
      await dialog.getByRole('tab', { name: '編輯資料' }).click()
      await verify(button(dialog, '儲存變更'), '停用', info)
      await snapshot(page, '護照編輯')
      await dialog.getByRole('tab', { name: '存摺與操作' }).click()
      await snapshot(page, '護照存摺')
    })

    test('今日任務的更多、發布及停用', async ({ page }, info) => {
      await prepare(page)
      const more = page.locator('.ppt-today-card__more').first()
      await expect(more).toBeVisible()
      await expect(more).toBeEnabled()
      const moreLook = await look(more)
      expect(moreLook).toMatchObject({ width: 32, height: 32, radius: '8px', border: 'none', shadow: 'none' })
      expect(moreLook.font).toBeGreaterThanOrEqual(12)
      expect(contrast(moreLook.color, 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(4.5)
      const moreArea = await more.evaluate(controlHitArea)
      // 基準可點範圍（12/8 晚修訂）：32px 本體，左側延伸 2px，右側延伸 6px。
      expect(moreArea.width).toBe(40)
      expect(moreArea.height).toBeGreaterThanOrEqual(44)
      await more.click()
      await expect(page.getByRole('menuitem', { name: '作廢' })).toBeVisible()
      await snapshot(page, '今日任務更多')
      await page.keyboard.press('Escape')
      const publish = button(page, '發布新任務')
      await expect(publish).toBeVisible()
      await expect(publish).toBeEnabled()
      const publishLook = await look(publish)
      expect(publishLook).toMatchObject({
        height: 40, radius: '12px', border: 'solid',
        shadow: 'rgba(62, 50, 35, 0.06) 0px 1px 2px 0px', color: 'rgb(255, 255, 255)',
      })
      expect(publishLook.font).toBeGreaterThanOrEqual(15)
      expect(contrast(publishLook.color, publishLook.face)).toBeGreaterThanOrEqual(4.5)
      const publishArea = await publish.evaluate(controlHitArea)
      expect(publishArea.width).toBeGreaterThanOrEqual(44)
      expect(publishArea.height).toBeGreaterThanOrEqual(44)
      await publish.click()
      const form = page.locator('.ppt-today-form')
      const submit = button(form, '發布')
      await verify(submit, '停用', info)
      await form.getByRole('textbox').first().fill(title + '二')
      await verify(submit, '主要', info)
      await verifyTab(page, submit)
      await snapshot(page, '今日任務發布')
    })

    test('布告欄編輯的主要與慎用', async ({ page }, info) => {
      await prepare(page)
      await page.evaluate(() => window.__pptTest.board.seed({ notes: [
        { id: 'example', text: '測試公告', color: 0, rotation: 0 },
      ] }))
      await page.getByRole('button', { name: '編輯村莊布告欄' }).click()
      const dialog = page.getByRole('dialog').filter({ has: page.locator('.ppt-board-editor') })
      const create = button(dialog, '新增')
      await verify(create, '停用', info)
      await verify(button(dialog, '移除'), '慎用入口', info)
      await dialog.getByRole('textbox', { name: /新增/ }).fill('測試公告二')
      await verify(create, '主要', info)
      await snapshot(page, '布告欄')
    })

    test('月曆、課堂法寶、學生模式及地圖核取', async ({ page }) => {
      await prepare(page)
      await button(page, '展開月曆').click()
      const calendar = page.getByRole('dialog', { name: '月曆' })
      const date = calendar.locator('button[data-date]:not([data-today], [aria-pressed="true"])').first()
      expect(await look(date)).toMatchObject({ width: 44, height: 44 })
      expect(await look(date.locator('.ppt-journal__day-mark'))).toMatchObject({ width: 28, height: 28, radius: '50%', shadow: 'none' })
      await snapshot(page, '村莊日誌')
      await button(page, '收起月曆').click()
      await revealWorkFunctions(page)
      await button(page, '課堂法寶').click()
      const gadgets = page.getByRole('dialog', { name: '課堂法寶' })
      await expect(button(gadgets, '開始')).toBeVisible()
      await snapshot(page, '課堂法寶時鐘')
      await gadgets.getByRole('tab', { name: '幸運抽籤' }).click()
      await expect(button(gadgets, '開始抽籤')).toBeVisible()
      await snapshot(page, '課堂法寶抽籤')
      await button(gadgets, '關閉').click()
      await page.evaluate(async () => {
        await window.__pptTest.workPage.seedTodayTasks([{ title: '測試點收' }])
        await window.__pptTest.studentMode.enter()
      })
      await expect(page.getByRole('heading', { name: '學生點收' })).toBeVisible()
      await snapshot(page, '學生模式')
      await button(page, '退出').click()
      await page.evaluate(() => {
        window.__pptTest.studentMode.leave()
        window.__pptTest.shell.navigate('map')
      })
      const checkbox = page.getByRole('checkbox', { name: '下次直接進工作畫面' })
      await checkbox.scrollIntoViewIfNeeded()
      await expect(checkbox).toBeVisible()
      await snapshot(page, '地圖核取')
    })
  })
}
