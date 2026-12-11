import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { inspectHitAreas, undersizedControls } from './appearance-hit-area.js'
import { button, checkinCard, enterCorrectionCheckin, openCheckin, openCorrection, seat } from './correction-checkin-fixture.js'

const sizes = [[1920, 1080], [1830, 974], [1180, 820]]
const states = ['記訂正-全班要訂正', '記訂正-點掉3位', '點收-免交與在家自學']
const screenshotDir = process.env.PPT_SCREEN2_CAPTURE
const measurementsDir = process.env.PPT_SCREEN2_MEASUREMENTS
const committedDir = 'docs/revamp/外觀基準-20261208/實作截圖/按科目排除/'
const filename = (name, width, height) => name + '-' + width + 'x' + height

test.use({ deviceScaleFactor: 1, reducedMotion: 'reduce', timezoneId: 'Asia/Taipei', locale: 'zh-TW' })

function smallVisibleText(root) {
  const output = []
  function collect(node, text, rectangles) {
    if (!text || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return
    const size = parseFloat(getComputedStyle(node).fontSize)
    if (size >= 13) return
    const visible = [...rectangles].some(box => {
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
    if (visible) output.push({ text, element: node.localName, className: node.className, size })
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let item = walker.nextNode(); item; item = walker.nextNode()) {
    const range = new Range()
    range.selectNodeContents(item)
    collect(item.parentElement, item.textContent.trim(), range.getClientRects())
  }
  for (const field of root.querySelectorAll('input:not([type="password"]), select, textarea')) {
    const text = field instanceof HTMLSelectElement ? field.selectedOptions[0]?.textContent : field.value || field.placeholder
    collect(field, text, field.getClientRects())
  }
  return output
}

function actionInView(node) {
  const { top, bottom, right, left } = node.getBoundingClientRect()
  let visibleTop = 0
  let visibleBottom = innerHeight
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY === 'visible') continue
    const bounds = parent.getBoundingClientRect()
    visibleTop = Math.max(visibleTop, bounds.top)
    visibleBottom = Math.min(visibleBottom, bounds.bottom)
  }
  return { label: node.textContent.trim(), top, bottom, visibleTop, visibleBottom,
    inside: top >= visibleTop && bottom <= visibleBottom && left >= 0 && right <= innerWidth }
}

async function measure(page, info, name, root, action) {
  const { width, height } = page.viewportSize()
  const file = filename(name, width, height)
  await expect(root).toBeVisible()
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  const small = await root.evaluate(smallVisibleText)
  const { overlap, outside } = await page.evaluate(inspectHitAreas)
  const undersized = await root.locator('button:enabled:not([aria-disabled="true"]), input:enabled:not([type=radio], [type=checkbox]), select:enabled')
    .evaluateAll(undersizedControls)
  const horizontal = await root.evaluate(node => [document.documentElement, node].map(element => element.scrollWidth - element.clientWidth))
  const actionPosition = await action.evaluate(actionInView)
  const data = JSON.stringify({ name, width, height, small, overlap, outside, undersized, horizontal, actionPosition }, null, 2) + '\n'
  await info.attach(file, { body: data, contentType: 'application/json' })
  if (measurementsDir) {
    await mkdir(measurementsDir, { recursive: true })
    await writeFile(join(measurementsDir, file + '.json'), data)
  }
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true })
    await page.screenshot({ path: join(screenshotDir, file + '.png'), animations: 'disabled' })
  }
  expect.soft(overlap, name + ' 可點範圍相交').toEqual([])
  expect.soft(outside, name + ' 可點範圍超出容器').toEqual([])
  expect.soft(undersized, name + ' 可點尺寸不足').toEqual([])
  expect.soft(horizontal, name + ' 水平捲軸差').toEqual([0, 0])
  if (width >= 1830 || name.startsWith('記訂正-')) {
    expect.soft(actionPosition.inside, name + ' 的 ' + actionPosition.label + ' 首屏座標 ' + actionPosition.top).toBe(true)
  }
}

for (const [width, height] of sizes) {
  test.describe(width + '×' + height, () => {
    test.use({ viewport: { width, height } })

    test('兩態記訂正與免交、在家自學點收截圖及量測', async ({ page }, info) => {
      await enterCorrectionCheckin(page, {
        homeBefore: [21], rounds: [5], counts: { on_time: 24 },
        marks: { 7: 'exempt', 14: 'missing', 15: 'exempt', 22: 'pending' },
      })
      const dialog = await openCorrection(page)
      await expect(button(dialog, '送出 21 人')).toBeEnabled()
      await measure(page, info, states[0], dialog, button(dialog, '送出 21 人'))
      for (const number of [3, 10, 18]) await seat(dialog, number).click()
      await expect(button(dialog, '送出 18 人')).toBeEnabled()
      await measure(page, info, states[1], dialog, button(dialog, '送出 18 人'))
      await button(dialog, '取消').click()
      if (width === 1180) {
        await page.evaluate(() => window.__pptTest.plaza.updateStudent(15, { group_key: 'F' }))
      }
      const root = await openCheckin(page)
      const exempt = button(checkinCard(page, 15), '15號 測試15，免交')
      const home = button(checkinCard(page, 21), '21號 測試21，在家自學')
      await expect(exempt).toBeDisabled()
      await expect(home).toBeDisabled()
      if (width === 1180) await home.scrollIntoViewIfNeeded()
      await expect(exempt).toBeInViewport()
      await expect(home).toBeInViewport()
      await measure(page, info, states[2], root, button(root, '完成點收'))
    })

    test('三張交付圖皆為對應視窗尺寸的 PNG', async () => {
      for (const state of states) {
        const file = filename(state, width, height) + '.png'
        const image = await readFile(join(screenshotDir ?? committedDir, file))
        expect(image.subarray(0, 8).toString('hex'), file).toBe('89504e470d0a1a0a')
        expect([image.readUInt32BE(16), image.readUInt32BE(20)], file).toEqual([width, height])
      }
    })
  })
}
