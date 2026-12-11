import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect } from '@playwright/test'
import { DEMO_ROWS } from '../src/revamp/testing/demo/demo-class.js'
import { inspectHitAreas, undersizedControls } from './appearance-hit-area.js'

export async function nameSyntheticClassAndGroups(page) {
  const rows = DEMO_ROWS.filter(row => row.entity === 'class' || row.entity === 'group')
    .map(row => ({ ...row, rev: row.rev + 1, value: row.entity === 'class'
      ? { ...row.value, name: '合成班級', teacher_name: '合成教師' }
      : { ...row.value, name: '合成' + row.value.name } }))
  await page.evaluate(rows => window.__pptTest.studentMode.writeRows(rows), rows)
  await expect(page.locator('.ppt-class-name')).toHaveText('合成班級')
}

function smallVisibleText(root) {
  const entries = new Map()
  function collect(element, text, rectangles) {
    const size = parseFloat(getComputedStyle(element).fontSize)
    if (!text?.trim() || size >= 13 || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return
    const visible = Array.from(rectangles).some(box => {
      const left = Math.max(0, box.left)
      const right = Math.min(innerWidth, box.right)
      const top = Math.max(0, box.top)
      const bottom = Math.min(innerHeight, box.bottom)
      if (left >= right || top >= bottom) return false
      return [0.2, 0.5, 0.8].some(fraction => {
        const hit = document.elementFromPoint(left + (right - left) * fraction, (top + bottom) / 2)
        return hit?.contains(element) || element.contains(hit)
      })
    })
    if (!visible) return
    const entry = entries.get(element)
    if (entry) entry.text += text
    else entries.set(element, { text, element: element.localName, className: element.getAttribute('class') ?? '', size })
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const range = new Range()
    range.selectNodeContents(node)
    collect(node.parentElement, node.textContent, range.getClientRects())
  }
  for (const field of root.querySelectorAll('input:not([type="password"]), textarea, select')) {
    const text = field instanceof HTMLSelectElement ? field.selectedOptions[0]?.textContent : field.value || field.placeholder
    collect(field, text, field.getClientRects())
  }
  return [...entries.values()].map(entry => ({ ...entry, text: entry.text.trim() }))
}

function noticeGeometry(notice) {
  const bounds = notice.getBoundingClientRect()
  const range = new Range()
  range.selectNodeContents(notice)
  const style = getComputedStyle(notice)
  const lineHeight = parseFloat(style.lineHeight) || range.getClientRects()[0].height
  const buttons = [...notice.parentElement.querySelectorAll('button')].map(button => {
    const rect = button.getBoundingClientRect()
    const overlaps = bounds.left < rect.right && bounds.right > rect.left &&
      bounds.top < rect.bottom && bounds.bottom > rect.top
    return { text: button.innerText, overlaps, left: rect.left, right: rect.right }
  })
  return {
    height: bounds.height, lineHeight, fontSize: parseFloat(style.fontSize), color: style.color,
    left: bounds.left, right: bounds.right, buttons,
  }
}

export async function measureVoidNotice(page, info, state, root, { notice, overdue } = {}) {
  const { width, height } = page.viewportSize()
  const name = state + '-' + width + 'x' + height
  await expect(root).toBeVisible()
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  const small = await root.evaluate(smallVisibleText)
  const { overlap, outside } = await page.evaluate(inspectHitAreas)
  const undersized = await root.locator('button:enabled:not([aria-disabled="true"]), input:enabled, select:enabled')
    .evaluateAll(undersizedControls)
  const horizontal = await root.evaluate(node => [document.documentElement, node].map(element => element.scrollWidth - element.clientWidth))
  const unexpectedText = (await root.innerText()).match(/\b\d{4}-\d{2}-\d{2}\b|null|undefined/g) ?? []
  const footer = notice ? await notice.evaluate(noticeGeometry) : null
  const json = JSON.stringify({ state, width, height, small, overlap, outside, undersized, horizontal, unexpectedText, footer, overdue }, null, 2) + '\n'
  await info.attach(name, { body: json, contentType: 'application/json' })
  const measurements = process.env.PPT_VOIDNOTE_MEASURES
  if (measurements) {
    await mkdir(measurements, { recursive: true })
    await writeFile(join(measurements, name + '.json'), json)
  }
  const shots = process.env.PPT_VOIDNOTE_SHOTS
  if (shots) {
    await mkdir(shots, { recursive: true })
    await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' })
  }

  expect.soft(overlap, name + ' 可點範圍相交').toEqual([])
  expect.soft(outside, name + ' 可點範圍超出容器').toEqual([])
  expect.soft(undersized, name + ' 可點尺寸不足').toEqual([])
  expect.soft(horizontal, name + ' 水平捲軸差').toEqual([0, 0])
  expect.soft(unexpectedText, name + ' 可見文字').toEqual([])
  if (footer) {
    expect.soft(footer.height, name + ' 提示列不折行').toBeLessThanOrEqual(footer.lineHeight * 1.5)
    expect.soft(footer.buttons.map(({ text, overlaps }) => [text, overlaps]), name + ' 提示列不碰按鈕')
      .toEqual([['取消', false], ['送出', false]])
  }
}
