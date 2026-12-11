import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { inspectHitAreas } from './appearance-hit-area.js'
import { assignment, openClassroomPassport, openStudentCheckin, startCheckin } from './classroom-fixture.js'
import { button, openCard, passport, tab } from './passport-fixture.js'

const shotDir = process.env.PPT_CLASSROOM_SCREENSHOTS
const reportDir = process.env.PPT_CLASSROOM_MEASUREMENTS
const dimensions = [[1920, 1080], [1830, 974], [1180, 820]]
const caption = '.ppt-plaza-card__seat, .ppt-plaza-card__balance, .ppt-checkin-card__seat, ' +
  '.ppt-student-mode__identity > span:first-child:not(.ppt-avatar)'

test.use({ timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

function visibleText(root, caption) {
  const entries = []
  function collect(node, text, rectangles) {
    if (!text || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return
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
    if (!visible) return
    const style = getComputedStyle(node)
    entries.push({ text, element: node.localName, className: typeof node.className === 'string' ? node.className : '',
      size: parseFloat(style.fontSize), caption: Boolean(node.closest(caption)) })
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let item = walker.nextNode(); item; item = walker.nextNode()) {
    const text = item.textContent.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const range = new Range()
    range.selectNodeContents(item)
    collect(item.parentElement, text, range.getClientRects())
  }
  for (const field of root.querySelectorAll('input:not([type="radio"], [type="checkbox"], [type="password"]), textarea, select')) {
    const text = field instanceof HTMLSelectElement ? field.selectedOptions[0]?.textContent : field.value || field.placeholder
    collect(field, text, field.getClientRects())
  }
  return entries
}

async function measure(page, info, name, root, actions = []) {
  const { width, height } = page.viewportSize()
  const file = `${name}-${width}x${height}`
  await expect(root).toBeVisible()
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  const text = await root.evaluate(visibleText, caption)
  const small = text.filter(entry => entry.size < 13)
  const { overlap, outside } = await page.evaluate(inspectHitAreas)
  const horizontal = await root.evaluate(node => [document.documentElement, node].map(element => element.scrollWidth - element.clientWidth))
  const firstScreen = []
  for (const locator of actions) {
    for (const element of await locator.all()) {
      firstScreen.push(await element.evaluate(node => {
        const { top, right, bottom, left } = node.getBoundingClientRect()
        return { text: node.textContent.trim(), inside: top >= 0 && left >= 0 && right <= innerWidth && bottom <= innerHeight }
      }))
    }
  }
  const report = { name, width, height, horizontal, overlap, outside, firstScreen, small, text }
  const data = JSON.stringify(report, null, 2) + '\n'
  await info.attach(file, { body: data, contentType: 'application/json' })
  if (reportDir) {
    await mkdir(reportDir, { recursive: true })
    await writeFile(join(reportDir, file + '.json'), data)
  }
  if (shotDir) {
    await mkdir(shotDir, { recursive: true })
    await page.screenshot({ path: join(shotDir, file + '.png'), animations: 'disabled' })
  }
  expect.soft(text.length, name + ' 可見文字').toBeGreaterThan(0)
  expect.soft(small.filter(entry => !entry.caption), name + ' 小於 13px 的非座號及餘額徽章').toEqual([])
  expect.soft(overlap, name + ' 可點範圍相交').toEqual([])
  expect.soft(outside, name + ' 可點範圍超出容器').toEqual([])
  expect.soft(horizontal, name + ' 水平捲軸差').toEqual([0, 0])
  if (width >= 1830) {
    expect.soft(firstScreen.filter(action => !action.inside), name + ' 不在第一屏的主要操作').toEqual([])
  }
}

for (const [width, height] of dimensions) {
  test.describe(`${width}×${height}`, () => {
    test.use({ viewport: { width, height } })

    test('老師點收與點收結果截圖及量測', async ({ page }, info) => {
      const taskId = await startCheckin(page, { marked: true })
      const checkin = page.locator('.ppt-checkin')
      await expect(button(checkin, '完成點收')).toBeInViewport()
      await measure(page, info, '學生點收-老師點收', checkin, [button(checkin, '完成點收')])
      await button(checkin, '離開').click()
      await page.evaluate(data => window.__pptTest.checkinResult.show(data), { taskId, title: assignment, count: 20 })
      await expect(page.locator('.ppt-plaza-card--result').first()).toBeVisible()
      await measure(page, info, '學生點收-點收結果', page.locator('.ppt-work-col--plaza'))
    })

    test('學生點收與退出截圖及量測', async ({ page }, info) => {
      await openStudentCheckin(page, { useEntry: true })
      const studentMode = page.locator('.ppt-student-mode')
      const choices = studentMode.locator('.ppt-student-mode__intents label')
      await expect(choices).toHaveCount(4)
      await measure(page, info, '學生點收-學生點收', studentMode, [choices])
      await button(studentMode, '退出').click()
      await measure(page, info, '學生點收-退出', page.getByRole('alertdialog', { name: '退出學生點收', exact: true }))
    })

    test('護照四態截圖及量測', async ({ page }, info) => {
      await openClassroomPassport(page, 1, { forScreenshots: true })
      const dialog = passport(page)
      const tabs = dialog.getByRole('tablist')
      await expect(tabs).toBeInViewport()
      await measure(page, info, '學生護照-任務', dialog, [tabs])
      await tab(page, '存摺與操作').click()
      await measure(page, info, '學生護照-存摺', dialog, [tabs])
      if (width === 1920) {
        const rows = dialog.locator('[data-transaction-id]')
        const onScreen = await rows.evaluateAll(nodes => nodes.filter(node => {
          const { top, bottom } = node.getBoundingClientRect()
          return top >= 0 && bottom <= Math.min(innerHeight, node.closest('.ppt-passport-main').getBoundingClientRect().bottom)
        }).length)
        expect.soft(onScreen, '存摺第一屏完整交易列').toBeGreaterThanOrEqual(7)
      }
      await tab(page, '編輯資料').click()
      await measure(page, info, '學生護照-編輯資料', dialog, [tabs])
      await button(dialog, '關閉').click()
      await openCard(page, 2)
      await tab(page, '存摺與操作').click()
      await expect(dialog.getByText('尚無交易紀錄', { exact: true })).toBeVisible()
      await measure(page, info, '學生護照-存摺空白', dialog, [tabs])
    })
  })
}
