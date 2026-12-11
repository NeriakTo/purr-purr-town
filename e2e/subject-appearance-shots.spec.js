import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { added, member } from './agent-history-classroom-fixture.js'
import { actionRow, enterManagementHistory, expand, managementRows } from './agent-history-management-fixture.js'
import { inspectHitAreas, undersizedControls } from './appearance-hit-area.js'
import { button, passport, openCard, tab } from './passport-fixture.js'

const dimensions = [[1920, 1080], [1830, 974], [1180, 820]]
const screenshotDir = process.env.PPT_SUBJECT_SCREENSHOTS
const measurementsDir = process.env.PPT_SUBJECT_MEASUREMENTS
const { webOrigin } = readE2eSettings(process.env)

test.use({ deviceScaleFactor: 1, timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

function visibleText(root) {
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
      size: parseFloat(style.fontSize) })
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
  return { label: node.getAttribute('aria-label') || node.textContent.trim(),
    top, bottom, visibleTop, visibleBottom,
    inside: top >= visibleTop && bottom <= visibleBottom && left >= 0 && right <= innerWidth }
}

async function measure(page, info, name, root, action) {
  const { width, height } = page.viewportSize()
  const file = name + '-' + width + 'x' + height
  await expect(root).toBeVisible()
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  const small = (await root.evaluate(visibleText)).filter(entry => entry.size < 13)
  const { overlap, outside } = await page.evaluate(inspectHitAreas)
  const undersized = await root.locator('button:enabled, input:enabled:not([type=radio], [type=checkbox]), select:enabled')
    .evaluateAll(undersizedControls)
  const horizontal = await root.evaluate(node => [document.documentElement, node].map(element => element.scrollWidth - element.clientWidth))
  const actionPosition = action ? await action.evaluate(firstScreen) : null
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
  if (width >= 1830 && action) expect.soft(actionPosition.inside, name + ' 的 ' + actionPosition.label).toBe(true)
}

async function enterDemo(page) {
  await page.clock.setFixedTime(new Date('2026-12-08T01:00:00.000Z'))
  await page.goto(webOrigin)
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(async () => {
    const { demoClass, shell, plaza } = window.__pptTest
    await demoClass.enter()
    await plaza.updateStudent(7, { exempt_subjects: ['國語'] })
    await plaza.updateStudent(15, { exempt_subjects: ['國語'] })
    shell.navigate('work')
  })
}

const settingDialog = page => page.getByRole('dialog', { name: '村莊設定', exact: true })
const subjectArea = page => settingDialog(page).locator('.ppt-settings__subjects')

for (const [width, height] of dimensions) {
  test.describe(width + '×' + height, () => {
    test.use({ viewport: { width, height } })

    test('發布表單三態截圖及量測', async ({ page }, info) => {
      await enterDemo(page)
      await button(page, '發布新任務').click()
      const form = page.locator('.ppt-today-form')
      const publish = button(form, '發布')
      await form.getByRole('textbox', { name: '任務名稱', exact: true }).fill('合成語文練習')
      await expect(form.getByRole('button', { name: /^不用交/ })).toHaveCount(0)
      const radios = form.getByRole('radio')
      const tops = await radios.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top))
      expect(new Set(tops).size).toBe(1)
      await measure(page, info, '發布作業-沒有人排除', form, publish)
      await page.evaluate(() => window.__pptTest.plaza.updateStudent(21, { enrollment_status: 'home_study' }))
      await form.getByRole('radio', { name: '國語', exact: true }).click()
      const fold = button(form, '不用交 3 人')
      await expect(fold).toHaveAttribute('aria-expanded', 'false')
      await measure(page, info, '發布作業-有人排除收起', form, publish)
      await fold.click()
      await expect(fold).toHaveAttribute('aria-expanded', 'true')
      await measure(page, info, '發布作業-有人排除展開', form, publish)
    })

    test('護照不用交科目與一般設定截圖及量測', async ({ page }, info) => {
      await enterDemo(page)
      await openCard(page, 7)
      await tab(page, '編輯資料').click()
      const dialog = passport(page)
      await expect(button(dialog, '國語')).toHaveAttribute('aria-pressed', 'true')
      await measure(page, info, '護照-不用交的科目', dialog, button(dialog, '儲存變更'))
      await button(dialog, '關閉').click()
      await page.evaluate(() => window.__pptTest.shell.openFunction('settings'))
      await expect(subjectArea(page).getByRole('heading')).toHaveText('科目')
      await subjectArea(page).scrollIntoViewIfNeeded()
      await measure(page, info, '村莊設定-科目區', settingDialog(page))
    })

    test('小野科目摘要、科目落點截圖及量測', async ({ page }, info) => {
      const subjects = ['國語', '數學', '英語']
      const { root } = await enterManagementHistory(page, {
        records: [member('setting.set', [added('subjects', subjects)], { setting: { key: 'subjects' } })],
        rows: managementRows({ extraRows: [{ entity: 'setting', key: { key: 'subjects' }, rev: 2, value: { value: subjects } }] }),
      })
      const card = await expand(root, '合成管理批次')
      await expect(card.getByRole('table', { name: '前後值' })).toBeVisible()
      await measure(page, info, '摘要-改科目前後值', root)
      await button(actionRow(card, '改科目'), '前往更正：科目').click()
      const input = subjectArea(page).getByRole('textbox', { name: '新科目', exact: true })
      await expect(input).toBeFocused()
      await measure(page, info, '摘要-科目落點', settingDialog(page), input)
    })
  })
}
