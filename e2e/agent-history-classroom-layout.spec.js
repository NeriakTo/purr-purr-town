import process from 'node:process'
import { expect, test } from '@playwright/test'
import {
  actionRow, button, details, enterClassroomHistory, enterClassroomPicker, enterPickedClass, expand,
  openClassroomHistory, pickedClass,
} from './agent-history-classroom-fixture.js'

const viewportSizes = [[1440, 900], [1180, 820], [390, 844]]
const internalText = /\b(?:school_year|teacher_name|exempt_rules|seat_number|enrollment_status|group_key|class_id|class\.update_info|student\.\w+|group\.\w+|announcement\.\w+|seating\.save|STALE_STATE|NOT_UNDOABLE|CLASS_ARCHIVED|enrolled|home_study|transferred|archived|active|white|pale-blue|apricot|mint|cream|light-blue|green|unassigned|door|bookshelf|teacherdesk|\d+_\d+|OP-[\w-]+|obj_\w+|v2:[\w:-]+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\b|#[\da-f]{3,8}\b/i

async function inspect(page, root, stage, width) {
  await expect(root).toBeVisible()
  const metrics = await root.evaluate(async node => {
    await Promise.all(document.getAnimations().filter(animation =>
      animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
    const controls = [...node.querySelectorAll('button, input, select, summary, textarea')].filter(visible)
    const containers = [node, ...node.querySelectorAll(
      '.ppt-dialog__body, .ppt-agent-history, .ppt-settings__scroll, .ppt-passport-main, .ppt-squad-management__scroll, ' +
      '.ppt-board-editor, .ppt-seating__body, .ppt-seating__scroll, .ppt-entry-cards, article')]
    const fonts = controls.map(element => [element, element.innerText || element.getAttribute('aria-label')])
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (text.textContent.trim() && visible(text.parentElement)) fonts.push([text.parentElement, text.textContent])
    }
    return {
      text: [node.innerText, ...controls.map(control => control.selectedOptions?.[0]?.textContent ??
        (control.matches('textarea, input:not([type="radio"]):not([type="checkbox"])') ? control.value : ''))].join('\n'),
      small: fonts.filter(([element]) => parseFloat(getComputedStyle(element).fontSize) < 13)
        .map(([, label]) => label?.trim()),
      short: controls.filter(control => control.matches('button, select, summary') &&
        control.getBoundingClientRect().height < 44).map(element => element.innerText || element.getAttribute('aria-label')),
      overflow: containers.filter(element => visible(element) && element.clientWidth > 0 && element.scrollWidth > element.clientWidth)
        .map(element => element.className),
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }
  })
  const label = stage + ' ' + width
  expect.soft(metrics.text, label + ' 產品文字').not.toMatch(internalText)
  expect.soft(metrics.small, label + ' 字級未達 13px').toEqual([])
  expect.soft(metrics.short, label + ' 操作高度未達 44px').toEqual([])
  expect.soft(metrics.overflow, label + ' 橫向溢出區塊').toEqual([])
  expect.soft(metrics.pageOverflow, label + ' 頁面橫向溢出').toBe(false)
  if (process.env.PPT_CLASSROOM_HISTORY_SHOTS) {
    await page.screenshot({
      path: process.env.PPT_CLASSROOM_HISTORY_SHOTS + '/' + stage + '-' + width + '.png', animations: 'disabled',
    })
  }
}

test('班級摘要、全部更正落點及選班卡片符合三種尺寸與產品用字', async ({ browser, baseURL }) => {
  test.setTimeout(150_000)
  for (const [width, height] of viewportSizes) {
    const context = await browser.newContext({ baseURL, viewport: { width, height }, timezoneId: 'Asia/Taipei' })
    const page = await context.newPage()
    const check = (stage, root) => inspect(page, root, stage, width)
    try {
      await enterClassroomHistory(page)
      const root = await openClassroomHistory(page)
      await check('摘要', root)
      const card = await expand(root, '合成課堂批次')
      for (const [action, stage] of [
        ['改村莊基本資訊', '展開-基本資訊與封存'],
        ['新增村民', '展開-名冊'],
        ['改自動免交規則', '展開-免交規則條數'],
        ['小隊分配', '展開-小隊分配'],
        ['改小隊名稱與組長', '展開-小隊編輯'],
        ['新增公告', '展開-新增公告'],
        ['移除公告', '展開-移除公告與座位'],
      ]) {
        await actionRow(card, action).scrollIntoViewIfNeeded()
        await check(stage, root)
      }
      const note = details(actionRow(card, '改公告'))
      await note.scrollIntoViewIfNeeded()
      await check('公告收起', root)
      const full = note.getByText('查看完整內容', { exact: true })
      await full.click()
      await note.scrollIntoViewIfNeeded()
      await check('公告全文', root)
      await full.click()

      for (const [action, title, stage, ready] of [
        ['改村莊基本資訊', '村莊設定', '落點-基本資訊', '村莊別名（選填）'],
        ['新增村民', '5號 測試05', '落點-新增村民', '村民姓名'],
        ['改村民資料', '5號 測試05', '落點-改村民資料', '村民姓名'],
        ['改在學狀態', '5號 測試05', '落點-改在學狀態', '封存'],
        ['改自動免交規則', '5號 測試05', '落點-護照免交規則', '村民姓名'],
        ['小隊分配', '小隊管理', '落點-小隊分配', null],
        ['新增小隊', '小隊管理', '落點-新增小隊', '小隊名稱'],
        ['改小隊名稱與組長', '小隊管理', '落點-小隊編輯', '小隊名稱'],
        ['新增公告', '村莊布告欄', '落點-新增公告', '公告內容'],
        ['改公告', '村莊布告欄', '落點-布告欄', '公告內容'],
        ['移除公告', '村莊布告欄', '落點-移除公告', '公告內容'],
        ['調整座位表', '座位表', '落點-座位表', '行數（1 到 12）'],
      ]) {
        await actionRow(card, action).getByRole('button', { name: /^前往更正/ }).click()
        const dialog = page.getByRole('dialog', { name: title, exact: true })
        if (ready) await expect(dialog.getByLabel(ready, { exact: true }).first()).toBeVisible()
        else await expect(dialog.locator('button[data-history-destination]').first()).toBeVisible()
        await check(stage, dialog)
        await button(dialog, '回到小野摘要').click()
        await expect(root).toBeVisible()
      }
    } finally {
      await context.close()
    }
    const selection = await browser.newContext({ baseURL, viewport: { width, height }, timezoneId: 'Asia/Taipei' })
    const picker = await selection.newPage()
    try {
      await enterClassroomPicker(picker, 'archived')
      await enterPickedClass(picker)
      const root = await openClassroomHistory(picker)
      const card = await expand(root, '合成選班批次')
      await button(actionRow(card, '封存這個班'), '前往更正：這個班的封存').click()
      await expect(button(pickedClass(picker), '更多：取消封存')).toBeFocused()
      await inspect(picker, picker.locator('.ppt-entry-picker'), '落點-選班封存', width)
    } finally {
      await selection.close()
    }
  }
})
