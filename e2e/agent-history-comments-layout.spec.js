import process from 'node:process'
import { expect, test } from '@playwright/test'
import { assessmentLabels } from '../src/revamp/comments/assessment-editor-fields.js'
import { batch, button, expand, instant, openClassroomHistory } from './agent-history-classroom-fixture.js'
import { batchId, commentMember, enterCommentHistory, longObservation, recordsChanges,
  standardMembers } from './agent-history-comments-fixture.js'
import { undersizedControls } from './appearance-hit-area.js'
import { saveType } from './comment-assessment-editor-fixture.js'
import { dialogOf, expand as expandStudent, open } from './comments-fixture.js'

const internalText = /\b(?:school_year|teacher_name|exempt_rules|seat_number|enrollment_status|group_key|class_id|class\.update_info|student\.\w+|group\.\w+|announcement\.\w+|seating\.save|STALE_STATE|NOT_UNDOABLE|CLASS_ARCHIVED|enrolled|home_study|transferred|archived|active|white|pale-blue|apricot|mint|cream|light-blue|green|unassigned|door|bookshelf|teacherdesk|\d+_\d+|OP-[\w-]+|obj_\w+|v2:[\w:-]+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|taskTypes|semesterPeriods|ruleCategories|shopMeta|currency|correctionOverdueGraceDays|currentSemester|dutyJobId|schoolCommentClass|agentLimits|assignee_ids|student_ids|assignees|roster|duty_job|skipped_counts|already_paid|legacy_period|salary|cycle|category|kind|event|cadre|cleaning|other|daily|weekly|monthly|semester|once|submission\.(?:late|missing)|daily_quest\.complete|correction\.(?:confirmed|overdue)|manual|midterm|final|tier1|tier2|\d{4}-W\d{2}|null|true|false|payroll\.run|duty\.(?:set|pay)|job\.\w+|rule\.\w+|setting\.set|observation|comment|motto|comment_locked|motto_locked|(?:respect|cleanliness|order|courtesy|environment)_(?:[1-5]|suggestion)|group_activity|school_service|community_service|school_performance|external_performance|comment\.(?:save|set_lock)|comment_assessment\.save|COMMENT_LOCKED|ASSESSMENT_STALE)\b|#[\da-f]{3,8}\b/i
const controls = 'button, input:not([type="hidden"]), select, summary, textarea'
const scrollSelector = '[data-comments-scroll]'
const destinationSelector = '[data-history-destination]'
const recordsBatch = '合成多元表現'
const back = '回到小野摘要'

async function check(page, root, stage, width) {
  await expect(root).toBeVisible()
  const metrics = await root.evaluate(async (node, selector) => {
    await Promise.all(document.getAnimations().filter(animation =>
      animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
    const inputs = [...node.querySelectorAll(selector)].filter(visible)
    const containers = [node, ...node.querySelectorAll(
      '.ppt-dialog__body, .ppt-agent-history, .ppt-agent-history__values, [data-comments-scroll], ' +
      '[role="tabpanel"], [data-history-destination], .ppt-history-original',
    )]
    const fonts = inputs.map(element => [element, element.innerText || element.getAttribute('aria-label') || element.tagName])
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (text.textContent.trim() && visible(text.parentElement)) fonts.push([text.parentElement, text.textContent])
    }
    return {
      text: [node.innerText, ...inputs.flatMap(control =>
        control.matches('input:not([type="radio"]):not([type="checkbox"]), select, textarea')
          ? [control.value, control.selectedOptions?.[0]?.textContent] : [])].join('\n'),
      small: fonts.filter(([element]) => parseFloat(getComputedStyle(element).fontSize) < 12)
        .map(([, label]) => label.trim()),
      overflow: containers.filter(element => visible(element) && element.clientWidth > 0 && element.scrollWidth > element.clientWidth)
        .map(element => element.className || element.tagName),
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }
  }, controls)
  const short = await root.locator(controls + ', label.ppt-look-check').locator('visible=true').evaluateAll(undersizedControls)
  expect.soft(short, stage + ' 可點範圍').toEqual([])
  expect.soft(metrics.overflow, stage + ' 容器橫向溢出').toEqual([])
  expect.soft(metrics.pageOverflow, stage + ' 頁面橫向溢出').toBe(false)
  if (width === 390) return
  expect.soft(metrics.text, stage + ' 產品用字').not.toMatch(internalText)
  expect.soft(metrics.small, stage + ' 字級未達 12px').toEqual([])
  if (process.env.PPT_COMMENT_HISTORY_SHOTS) {
    await page.screenshot({
      path: process.env.PPT_COMMENT_HISTORY_SHOTS + '/' + stage + '-' + width + '.png', animations: 'disabled',
    })
  }
}

async function onFirstScreen(dialog, target) {
  await expect(target).toBeFocused()
  await expect.poll(() => dialog.locator(scrollSelector).evaluate(node => {
    const box = document.activeElement.getBoundingClientRect()
    const zone = node.getBoundingClientRect()
    return box.left >= Math.max(0, zone.left) && box.right <= Math.min(innerWidth, zone.right) &&
      box.top >= Math.max(0, zone.top) && box.bottom <= Math.min(innerHeight, zone.bottom)
  })).toBe(true)
}

async function checkHeader(dialog) {
  for (const name of [back, '關閉']) {
    await expect(button(dialog, name)).toBeVisible()
    expect(await button(dialog, name).evaluate(node => {
      const { left, top, right, bottom } = node.getBoundingClientRect()
      const frame = node.closest('[role="dialog"]').getBoundingClientRect()
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      return left >= frame.left && right <= frame.right && top >= frame.top && bottom <= frame.bottom &&
        (node === hit || node.contains(hit))
    }), name).toBe(true)
  }
}

for (const [width, height] of [[1920, 1080], [1830, 974], [1180, 820], [390, 844]]) {
  test.describe(width + '×' + height, () => {
    test.use({ viewport: { width, height } })

    test('評語摘要、四類落點、長文及過期對照符合外觀基準', async ({ page }) => {
      test.setTimeout(90_000)
      const flow = await enterCommentHistory(page, { batches: [
        batch(batchId, standardMembers), batch(recordsBatch, [commentMember(saveType, recordsChanges)], instant),
      ] })
      const summary = await openClassroomHistory(page)
      await check(page, summary, '01-摘要收合', width)
      const card = await expand(summary, batchId)
      await check(page, summary, '02-摘要展開', width)
      const go = (card, name, index = 0) => card.getByRole('button', {
        name: '前往更正：1號 測試01 ' + name, exact: true,
      }).nth(index)
      await go(card, '評語').click()
      const dialog = dialogOf(page)
      const observation = dialog.getByLabel('觀察紀錄', { exact: true })
      const scroll = dialog.locator(scrollSelector)
      const toggle = button(dialog, '展開小野修改前的觀察紀錄')
      await expect(toggle).toBeVisible()
      if (width === 1830) await onFirstScreen(dialog, observation)
      await check(page, dialog, '03-長文收合', width)
      await toggle.click()
      await expect(dialog.locator('[data-comment-history-full]')).toHaveJSProperty('textContent', longObservation)
      await observation.scrollIntoViewIfNeeded()
      await check(page, dialog, '04-長文展開', width)
      await scroll.evaluate(node => { node.scrollTop = node.scrollHeight })
      if (width === 1920) {
        await expect.poll(() => scroll.evaluate(node => {
          const row = [...node.querySelectorAll('.ppt-comments__student')].at(-1).getBoundingClientRect()
          const zone = node.getBoundingClientRect()
          return node.scrollTop > 0 && row.top >= zone.top && row.bottom <= zone.bottom
        })).toBe(true)
        await checkHeader(dialog)
      }
      await check(page, dialog, '05-長文捲底', width)
      await scroll.evaluate(node => { node.scrollTop = 0 })
      await button(dialog, back).focus()
      await check(page, dialog, '11-評語助手頁首', width)
      await button(dialog, back).click()

      await go(card, '評語', 1).click()
      const lock = button(dialog, '鎖定評語')
      await expect(lock).toHaveAttribute('data-history-destination', 'true')
      if (width === 1830) await onFirstScreen(dialog, lock)
      await check(page, dialog, '06-鎖定', width)
      await button(dialog, back).click()

      await go(card, '評量').click()
      const rate = dialog.getByLabel(assessmentLabels.respect_1, { exact: true })
      const suggestion = dialog.getByLabel(assessmentLabels.respect_suggestion, { exact: true })
      await expect(rate).toHaveAttribute('data-history-destination', 'true')
      if (width === 1830) await onFirstScreen(dialog, rate)
      await rate.evaluate(node => {
        const zone = node.closest('[data-comments-scroll]')
        zone.scrollTop += node.closest('fieldset').getBoundingClientRect().top - zone.getBoundingClientRect().top
      })
      await check(page, dialog, '07-行為', width)

      await suggestion.fill('合成老師的建議草稿')
      await flow.sync(flow.update(saveType, { respect_1: '部分符合', respect_suggestion: '合成同步後的建議' }))
      await expect(rate).toHaveValue('部分符合')
      await suggestion.blur()
      const issue = button(dialog, '要處理 1')
      await expect(issue).toBeFocused()
      await check(page, dialog, '09-評量要處理', width)
      await issue.click()
      const review = page.getByRole('alertdialog', { name: '需要處理', exact: true })
      await check(page, review, '10-評量對照', width)
      await button(review, '不改了').click()
      await button(dialog, back).click()

      await summary.getByRole('combobox', { name: '日期', exact: true }).selectOption('2026-12-08')
      const secondCard = await expand(summary, recordsBatch)
      await go(secondCard, '評量').click()
      const record = dialog.getByLabel('團體活動紀錄', { exact: true })
      await expect(record).toHaveAttribute('data-history-destination', 'true')
      if (width === 1830) await onFirstScreen(dialog, record)
      await check(page, dialog, '08-多元表現', width)
      await button(dialog, back).click()
      await page.keyboard.press('Escape')

      const regular = await open(page)
      await expandStudent(regular)
      await expect(regular.locator(destinationSelector + ', .ppt-history-original')).toHaveCount(0)
      await expect(button(regular, back)).toHaveCount(0)
      await expect(regular.getByText('評語可以請小野寫，寫好後從小野的對話複製，貼進學生的評語欄存檔。', {
        exact: true,
      })).toHaveCount(0)
      await check(page, regular, '12-平常入口', width)
    })
  })
}
