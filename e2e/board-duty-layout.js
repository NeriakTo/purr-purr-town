import process from 'node:process'
import { expect } from '@playwright/test'
import { inspectHitAreas, undersizedControls } from './appearance-hit-area.js'

const internalText = /\b(?:school_year|teacher_name|exempt_rules|seat_number|enrollment_status|group_key|class_id|class\.update_info|student\.\w+|group\.\w+|announcement\.\w+|seating\.save|STALE_STATE|NOT_UNDOABLE|ENTITY_INACTIVE|NOT_FOUND|CLASS_ARCHIVED|enrolled|home_study|transferred|archived|active|white|pale-blue|apricot|mint|cream|light-blue|green|unassigned|door|bookshelf|teacherdesk|\d+_\d+|OP-[\w-]+|obj_\w+|v2:[\w:-]+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|taskTypes|semesterPeriods|ruleCategories|shopMeta|currency|correctionOverdueGraceDays|currentSemester|dutyJobId|schoolCommentClass|agentLimits|assignee_ids|student_ids|assignees|roster|duty_job|skipped_counts|already_paid|legacy_period|salary|cycle|category|kind|event|cadre|cleaning|other|daily|weekly|monthly|semester|once|submission\.(?:late|missing)|daily_quest\.complete|correction\.(?:confirmed|overdue)|manual|midterm|final|tier1|tier2|\d{4}-W\d{2}|null|true|false|payroll\.run|duty\.(?:set|pay)|job\.\w+|rule\.\w+|setting\.set)\b|#[\da-f]{3,8}\b/i

export const dutyViewports = [[1920, 1080], [1830, 974], [1180, 820], [390, 844]]
const controls = 'button, input'
const dutyControlName = /^(?:從現有選擇|合成職務甲|合成職務乙|重新設定|發薪|確定|值日生座號)(?: |$)/

export async function checkDutyLayout(page, card, stage, width, checkFocus = false) {
  if (checkFocus && width === 1830) {
    expect(await card.evaluate(node => {
      if (!node.contains(document.activeElement)) return false
      const box = document.activeElement.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
    }), stage + ' 焦點位於第一屏').toBe(true)
  }
  await card.scrollIntoViewIfNeeded()
  const metrics = await card.evaluate(node => {
    const board = node.closest('.ppt-board')
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
    const containers = [board.closest('.ppt-work-col'), board, ...board.querySelectorAll('header, form, div, ul')]
    const actual = containers.filter(element => element && visible(element) && element.clientWidth > 0 &&
      element.scrollWidth > element.clientWidth).map(element => element.className)
    const small = [...board.querySelectorAll('button, input')]
      .filter(element => visible(element) && parseFloat(getComputedStyle(element).fontSize) < 12)
      .map(element => element.innerText || element.getAttribute('aria-label'))
    const text = document.createTreeWalker(board, NodeFilter.SHOW_TEXT)
    while (text.nextNode()) {
      const entry = text.currentNode
      if (entry.textContent.trim() && visible(entry.parentElement) && parseFloat(getComputedStyle(entry.parentElement).fontSize) < 12) {
        small.push(entry.textContent.trim())
      }
    }
    return { overflow: actual, small, text: board.innerText,
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }
  })
  const undersized = await card.locator(controls).evaluateAll(undersizedControls)
  const { overlap, outside } = await page.evaluate(inspectHitAreas)
  expect.soft(undersized, stage + ' 可點範圍').toEqual([])
  expect.soft(overlap.filter(({ element, other }) => dutyControlName.test(element) || dutyControlName.test(other)),
    stage + ' 可點範圍相交').toEqual([])
  expect.soft(outside.filter(({ element }) => dutyControlName.test(element)), stage + ' 可點範圍超出卡片').toEqual([])
  expect.soft(metrics.overflow, stage + ' 容器橫向溢出').toEqual([])
  expect.soft(metrics.pageOverflow, stage + ' 頁面橫向溢出').toBe(false)
  if (width === 390) return
  expect.soft(metrics.text, stage + ' 產品用字').not.toMatch(internalText)
  expect.soft(metrics.small, stage + ' 字級未達 12px').toEqual([])
  if (process.env.PPT_DUTY_DESTINATION_SHOTS) {
    await page.screenshot({
      path: process.env.PPT_DUTY_DESTINATION_SHOTS + '/' + stage + '-' + width + '.png', animations: 'disabled',
    })
  }
}
