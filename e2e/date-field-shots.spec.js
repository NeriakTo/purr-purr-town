import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { inspectHitAreas, undersizedControls } from './appearance-hit-area.js'
import { openCorrection } from './correction-checkin-fixture.js'
import {
  button, calendar, calendarCorners, enterDatePage, field, openEdit, openFunction,
  openHistory, openPublish, openRound,
} from './date-field-fixture.js'

const dimensions = [[1920, 1080], [1830, 974], [1180, 820]]
const screenshotDir = process.env.PPT_DATEFIELD_SCREENSHOTS
const measurementsDir = process.env.PPT_DATEFIELD_MEASUREMENTS

test.use({ deviceScaleFactor: 1, timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

function smallVisibleText(root) {
  const entries = []
  function collect(node, text, rectangles) {
    if (!text || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return
    const size = parseFloat(getComputedStyle(node).fontSize)
    if (size >= 13) return
    const visible = Array.from(rectangles).some(box => {
      const left = Math.max(0, box.left)
      const top = Math.max(0, box.top)
      const right = Math.min(innerWidth, box.right)
      const bottom = Math.min(innerHeight, box.bottom)
      if (left >= right || top >= bottom) return false
      return [0.2, 0.5, 0.8].some(fraction => {
        const element = document.elementFromPoint(left + (right - left) * fraction, (top + bottom) / 2)
        return element?.contains(node) || node.contains(element)
      })
    })
    if (visible) entries.push({ text, element: node.localName, className: node.getAttribute('class') ?? '', size })
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let item = walker.nextNode(); item; item = walker.nextNode()) {
    const range = new Range()
    range.selectNodeContents(item)
    collect(item.parentElement, item.textContent.replace(/\s+/g, ' ').trim(), range.getClientRects())
  }
  for (const field of root.querySelectorAll('input:not([type="radio"], [type="checkbox"], [type="password"]), textarea, select')) {
    const text = field instanceof HTMLSelectElement ? field.selectedOptions[0]?.textContent : field.value || field.placeholder
    collect(field, text, field.getClientRects())
  }
  return entries
}

function firstScreen(node) {
  const { top, right, bottom, left } = node.getBoundingClientRect()
  let visibleBottom = innerHeight
  let visibleTop = 0
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY === 'visible') continue
    const rect = parent.getBoundingClientRect()
    visibleBottom = Math.min(visibleBottom, rect.bottom)
    visibleTop = Math.max(visibleTop, rect.top)
  }
  return { label: node.textContent.trim(), top, bottom, visibleTop, visibleBottom,
    inside: top >= visibleTop && bottom <= visibleBottom && left >= 0 && right <= innerWidth }
}

async function measure(page, info, state, root, { popup = false, action } = {}) {
  const { width, height } = page.viewportSize()
  const name = state + '-' + width + 'x' + height
  const layer = calendar(page)
  await expect(root).toBeVisible()
  await expect(layer).toHaveCount(popup ? 1 : 0)
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  const small = await page.locator('body').evaluate(smallVisibleText)
  const { overlap, outside } = await page.evaluate(inspectHitAreas)
  const selector = 'button:enabled, input:enabled:not([type=radio], [type=checkbox]), select:enabled'
  const controls = popup ? root.locator(selector).or(layer.locator(selector)) : root.locator(selector)
  const undersized = await controls.evaluateAll(undersizedControls)
  const horizontal = await root.evaluate(node => [document.documentElement, node].map(element => element.scrollWidth - element.clientWidth))
  const corners = popup ? await calendarCorners(layer) : null
  const actionPosition = action ? await action.evaluate(firstScreen) : null
  const data = JSON.stringify({ state, width, height, small, overlap, outside, undersized, horizontal, corners, actionPosition }, null, 2) + '\n'
  await info.attach(name, { body: data, contentType: 'application/json' })
  if (measurementsDir) {
    await mkdir(measurementsDir, { recursive: true })
    await writeFile(join(measurementsDir, name + '.json'), data)
  }
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true })
    await page.screenshot({ path: join(screenshotDir, name + '.png'), animations: 'disabled' })
  }
  expect.soft(overlap, name + ' 可點範圍相交').toEqual([])
  expect.soft(outside, name + ' 可點範圍超出容器').toEqual([])
  expect.soft(undersized, name + ' 可點尺寸不足').toEqual([])
  expect.soft(horizontal, name + ' 水平捲軸差').toEqual([0, 0])
  if (popup) expect.soft(corners, name + ' 月曆四角').toEqual({ inside: true, corners: [true, true, true, true] })
  if (width >= 1830 && action) expect.soft(actionPosition.inside, name + ' 的 ' + actionPosition.label).toBe(true)
}

for (const [width, height] of dimensions) {
  test(`${width}×${height} 九種日期欄位狀態截圖與量測`, async ({ page }, info) => {
    await enterDatePage(page, { width, height })
    const publish = await openPublish(page)
    const due = field(publish, '截止日')
    await due.fill('2026-12-20')
    await field(publish, '任務名稱').focus()
    await measure(page, info, '01-發布月曆收起', publish)
    await due.click()
    await measure(page, info, '02-發布月曆打開', publish, { popup: true })
    await due.press('Escape')
    await due.fill('2026/02/30')
    await field(publish, '任務名稱').focus()
    await expect(due).toHaveAttribute('data-date-invalid', 'true')
    await measure(page, info, '03-發布截止日不合法', publish)
    await button(publish, '取消').click()

    const edit = await openEdit(page)
    await field(edit, '截止日').click()
    await measure(page, info, '04-編輯月曆打開', edit, { popup: true })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    const correction = await openCorrection(page)
    const submit = button(correction, /^送出 \d+ 人$/)
    await measure(page, info, '05-記訂正並排月曆收起', correction, { action: submit })
    await field(correction, '期限（選填）').click()
    await measure(page, info, '06-記訂正月曆打開', correction, { popup: true, action: submit })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    const round = await openRound(page)
    await field(round, '期限（可空白）').click()
    await measure(page, info, '07-改期限月曆打開', round, { popup: true })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    const settings = await openFunction(page, 'settings', '村莊設定')
    await field(settings, '期中 起').click()
    await measure(page, info, '08-學期區間月曆打開', settings, { popup: true })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    const history = await openHistory(page)
    await field(history, '起').click()
    await measure(page, info, '09-村莊歷史篩選月曆打開', history, { popup: true })
  })
}
