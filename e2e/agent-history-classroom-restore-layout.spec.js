import process from 'node:process'
import { expect, test } from '@playwright/test'
import { button } from './agent-history-classroom-fixture.js'
import { boardRows, original, recovery, restoreAnnouncement, restoreSeating } from './agent-history-classroom-restore-fixture.js'

const sizes = [[1440, 900], [1180, 820], [390, 844]]
const internalText = /\b(?:school_year|teacher_name|exempt_rules|seat_number|enrollment_status|group_key|class_id|(?:class|student|group|announcement|seating|batch)\.\w+|STALE_STATE|NOT_UNDOABLE|CLASS_ARCHIVED|enrolled|home_study|transferred|archived|active|white|pale-blue|apricot|mint|cream|light-blue|green|unassigned|blackboard|podium|door|window|trash|broom|bookshelf|cabinet|storage|chair|teacherdesk|\d+_\d+|OP-[\w-]+|obj_\w+|v2:[\w:-]+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\b|#[\da-f]{3,8}\b|合成任意色名/i

async function inspect(page, dialog, stage, width) {
  await expect(dialog).toBeVisible()
  const metrics = await dialog.evaluate(async node => {
    await Promise.all(document.getAnimations().filter(animation =>
      animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
    const controls = [...node.querySelectorAll('button, input, select, summary, textarea')].filter(visible)
    const containers = [node, ...node.querySelectorAll(
      '.ppt-dialog__body, .ppt-seating__original, .ppt-seating__body, .ppt-seating__room, .ppt-board-editor, ' +
      '.ppt-board-editor__restore, .ppt-board-editor__add, .ppt-board-editor__row',
    )]
    const fontTargets = controls.map(element => [element, element.innerText || element.getAttribute('aria-label')])
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const item = walker.currentNode
      if (item.textContent.trim() && visible(item.parentElement)) fontTargets.push([item.parentElement, item.textContent])
    }
    const contains = (outer, inner) => inner.left >= outer.left && inner.right <= outer.right &&
      inner.top >= outer.top && inner.bottom <= outer.bottom
    const marks = [...node.querySelectorAll('.ppt-seating__current-move, .ppt-seating__original-tag')]
    const outside = marks.filter(mark => {
      const number = mark.querySelector('b')
      const range = document.createRange()
      range.selectNodeContents(number)
      const cell = mark.closest('.ppt-seating__cell')
      return !contains(cell.getBoundingClientRect(), range.getBoundingClientRect()) ||
        !contains((mark.closest('button') ?? cell).getBoundingClientRect(), mark.getBoundingClientRect())
    }).map(mark => mark.textContent)
    const overlapping = [...node.querySelectorAll('.ppt-seating__cell[data-original]')].filter(cell => {
      const [current, prior] = [cell.querySelector('.ppt-seating__current-move b'), cell.querySelector('.ppt-seating__original-tag')]
      if (!current || !prior) return false
      const a = current.getBoundingClientRect()
      const b = prior.getBoundingClientRect()
      return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    }).map(cell => cell.innerText)
    const scroll = node.querySelector('.ppt-seating__scroll')?.getBoundingClientRect()
    const dialog = node.getBoundingClientRect()
    return {
      text: [node.innerText, ...controls.map(control => control.selectedOptions?.[0]?.textContent ??
        (control.matches('textarea, input:not([type="radio"]):not([type="checkbox"])') ? control.value : ''))].join('\n'),
      small: fontTargets.filter(([element]) => parseFloat(getComputedStyle(element).fontSize) < 13)
        .map(([, label]) => label?.trim()),
      short: controls.filter(control => control.matches('button, select, summary') &&
        control.getBoundingClientRect().height < 44).map(element => element.innerText || element.getAttribute('aria-label')),
      overflow: containers.filter(element => visible(element) && element.clientWidth > 0 && element.scrollWidth > element.clientWidth)
        .map(element => element.className),
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      scrollEscapesDialog: Boolean(scroll && (scroll.left < dialog.left || scroll.right > dialog.right)),
      outside, overlapping,
    }
  })
  const label = stage + ' ' + width
  expect.soft(metrics.text, label + ' 產品文字').not.toMatch(internalText)
  expect.soft(metrics.small, label + ' 字級未達 13px').toEqual([])
  expect.soft(metrics.short, label + ' 操作高度未達 44px').toEqual([])
  expect.soft(metrics.overflow, label + ' 橫向溢出區塊').toEqual([])
  expect.soft(metrics.pageOverflow, label + ' 頁面橫向溢出').toBe(false)
  expect.soft(metrics.scrollEscapesDialog, label + ' 座位捲動區超出對話框').toBe(false)
  expect.soft(metrics.outside, label + ' 座號或標示超出格子').toEqual([])
  expect.soft(metrics.overlapping, label + ' 目前及原座位標示重疊').toEqual([])
  if (process.env.PPT_CLASSROOM_HISTORY_SHOTS) {
    await page.screenshot({
      path: process.env.PPT_CLASSROOM_HISTORY_SHOTS + '/' + stage + '-' + width + '.png', animations: 'disabled',
    })
  }
}

for (const [width, height] of sizes) {
  test.describe(width + ' 像素', () => {
    test.use({ viewport: { width, height }, timezoneId: 'Asia/Taipei' })

    test('座位標示、學生視角、完整與部分排回符合尺寸及文字守則', async ({ page, browser, baseURL }) => {
      const { dialog } = await restoreSeating(page)
      await expect(original(dialog)).toHaveCount(4)
      await expect(dialog.locator('.ppt-seating__cell--outside').filter({ hasText: '原：5號 測試05' })).toBeVisible()
      await expect(dialog.locator('.ppt-seating__cell[data-original]').locator('.ppt-seating__current-move')).toHaveCount(2)
      await inspect(page, dialog, '座位表-標示與延伸格', width)
      await button(dialog, '切換為學生視角').click()
      await expect(button(dialog, '切換為老師視角')).toBeVisible()
      await inspect(page, dialog, '座位表-學生視角', width)
      await button(dialog, '排回小野修改前').click()
      await expect(original(dialog)).toHaveCount(0)
      await expect(button(dialog, '關閉')).toBeFocused()
      await inspect(page, dialog, '座位表-排回後', width)

      // 第二個狀態需要獨立的版本與本機列。
      const second = await browser.newContext({ baseURL, viewport: { width, height }, timezoneId: 'Asia/Taipei' })
      try {
        const blockedPage = await second.newPage()
        const blocked = (await restoreSeating(blockedPage, { blocked: true })).dialog
        await button(blocked, '排回小野修改前').click()
        await expect(blocked.getByText(/^3 位村民沒排回/)).toBeVisible()
        await inspect(blockedPage, blocked, '座位表-有人沒排回', width)
      } finally {
        await second.close()
      }
    })

    test('公告找回、被拒及貼回後符合尺寸及文字守則', async ({ page }) => {
      const { dialog } = await restoreAnnouncement(page, { rejectAnnouncementSaves: 1, color: '#DFF5E1' })
      const row = recovery(dialog)
      await expect(button(row, '重新貼回')).toBeFocused()
      await inspect(page, dialog, '布告欄-找回列', width)
      await button(row, '重新貼回').click()
      await expect(row.getByRole('alert')).toHaveText('公告沒有存')
      await inspect(page, dialog, '布告欄-貼回被拒', width)
      await button(row, '重新貼回').click()
      await expect(boardRows(dialog)).toHaveCount(3)
      await expect(boardRows(dialog).nth(1).getByRole('textbox')).toBeFocused()
      await inspect(page, dialog, '布告欄-貼回後', width)
    })
  })
}
