import process from 'node:process'
import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'
import {
  actionRow, button, details, dutyPay, enterManagementHistory, expand, late, managementBatch,
  managementCases, managementRows, noPayroll, payroll, thirdJob,
} from './agent-history-management-fixture.js'
import { diff, member } from './agent-history-classroom-fixture.js'

const internalText = /\b(?:school_year|teacher_name|exempt_rules|seat_number|enrollment_status|group_key|class_id|class\.update_info|student\.\w+|group\.\w+|announcement\.\w+|seating\.save|STALE_STATE|NOT_UNDOABLE|CLASS_ARCHIVED|enrolled|home_study|transferred|archived|active|white|pale-blue|apricot|mint|cream|light-blue|green|unassigned|door|bookshelf|teacherdesk|\d+_\d+|OP-[\w-]+|obj_\w+|v2:[\w:-]+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|taskTypes|semesterPeriods|ruleCategories|shopMeta|currency|correctionOverdueGraceDays|currentSemester|dutyJobId|schoolCommentClass|agentLimits|assignee_ids|student_ids|assignees|roster|duty_job|skipped_counts|already_paid|legacy_period|salary|cycle|category|kind|event|cadre|cleaning|other|daily|weekly|monthly|semester|once|submission\.(?:late|missing)|daily_quest\.complete|correction\.(?:confirmed|overdue)|manual|midterm|final|tier1|tier2|\d{4}-W\d{2}|null|true|false|payroll\.run|duty\.(?:set|pay)|job\.\w+|rule\.\w+|setting\.set)\b|#[\da-f]{3,8}\b/i

const inputSelector = 'button, input:not([type="hidden"]), select, summary, textarea'
const hitSelector = 'button, input:not([type="hidden"]):not(.ppt-look-check__input), select, summary, textarea, label.ppt-look-check'

async function check(page, root, stage, width) {
  await expect(root).toBeVisible()
  const metrics = await root.evaluate(async (node, selector) => {
    await Promise.all(document.getAnimations().filter(animation =>
      animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
    const visible = element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible'
    const controls = [...node.querySelectorAll(selector)].filter(visible)
    const containers = [node, ...node.querySelectorAll('.ppt-dialog__body, .ppt-agent-history, .ppt-agent-history__values, ' +
      'article, table, [role="tabpanel"], .ppt-settings__tabbar, .ppt-settings section, [data-history-destination]')]
    const fonts = controls.map(element => [element, element.innerText || element.getAttribute('aria-label') || element.tagName])
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (text.textContent.trim() && visible(text.parentElement)) fonts.push([text.parentElement, text.textContent])
    }
    return {
      text: [node.innerText, ...controls.map(control => control.selectedOptions?.[0]?.textContent ??
        (control.matches('textarea, input:not([type="radio"]):not([type="checkbox"])') ? control.value : ''))].join('\n'),
      small: fonts.filter(([element]) => parseFloat(getComputedStyle(element).fontSize) < 12)
        .map(([, label]) => label.trim()),
      overflow: containers.filter(element => visible(element) && element.clientWidth > 0 && element.scrollWidth > element.clientWidth)
        .map(element => element.className || element.tagName),
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }
  }, inputSelector)
  const short = await root.locator(hitSelector).evaluateAll(undersizedControls)
  expect.soft(short, stage + ' 可點範圍').toEqual([])
  expect.soft(metrics.overflow, stage + ' 容器橫向溢出').toEqual([])
  expect.soft(metrics.pageOverflow, stage + ' 頁面橫向溢出').toBe(false)
  if (width === 390) return
  expect.soft(metrics.text, stage + ' 產品用字').not.toMatch(internalText)
  expect.soft(metrics.small, stage + ' 字級未達 12px').toEqual([])
  if (process.env.PPT_MANAGEMENT_HISTORY_SHOTS) {
    await page.screenshot({
      path: process.env.PPT_MANAGEMENT_HISTORY_SHOTS + '/' + stage + '-' + width + '.png', animations: 'disabled',
    })
  }
}

const eventEdit = member('rule.save', [diff('amount', -3, -5)], { rule: late, amount: -5 })
const destinations = [
  ['改職務', '職務'], ['改規則', '手動規則'], ['改規則', '事件規則', late.name + ' · 遲交扣分'],
  ['改任務類型', '任務類型'], ['改學期區間', '學期區間'], ['改年級和班序', '年級和班序'],
  ['改類別管理', '類別管理'], ['改商店資訊', '商店資訊'], ['改貨幣設定', '貨幣設定'],
  ['改逾期寬限天數', '逾期寬限天數'], ['改當前學期', '當前學期'],
]

for (const [width, height] of [[1920, 1080], [1830, 974], [1180, 820], [390, 844]]) {
  test.describe(width + '×' + height, () => {
    test.use({ viewport: { width, height } })

    test('管理摘要、薪資明細及更正落點符合尺寸基準', async ({ page }) => {
      test.setTimeout(90_000)
      const rows = managementRows().map(row => row.entity === 'job' && row.key.job_id === thirdJob.id ? {
        ...row, value: { ...row.value, assignee_ids: ['10000000-0000-4000-8000-000000000029'] },
      } : row)
      const { root } = await enterManagementHistory(page, {
        rows, batches: [
          managementBatch('合成管理批次', [payroll, dutyPay, ...managementCases, eventEdit]),
          managementBatch('合成沒有發放', [noPayroll]),
        ],
      })
      await check(page, root, '摘要', width)
      const card = await expand(root, '合成管理批次')
      for (const [action, stage] of [
        ['發放薪資', '發薪-有跳過'], ['發放值日薪資', '值日薪資'],
        ['新增職務', '展開-職務'], ['改職務', '展開-改職務'], ['指派村民', '展開-指派與值日'],
        ['新增規則', '展開-新增與修改規則'], ['停用規則', '展開-停用規則與設定'], ['改任務類型', '展開-設定'],
      ]) {
        await details(actionRow(card, action).first()).scrollIntoViewIfNeeded()
        await check(page, root, stage, width)
      }
      const empty = await expand(root, '合成沒有發放')
      await details(actionRow(empty, '發放薪資')).scrollIntoViewIfNeeded()
      await check(page, root, '發薪-沒有發放', width)
      await expand(root, '合成管理批次')
      for (const [action, stage, subject] of destinations) {
        const row = actionRow(card, action)
        const target = subject ? row.filter({ has: page.getByText(subject, { exact: true }) }) : row.first()
        await target.getByRole('button', { name: /^前往更正/ }).click()
        const dialog = page.getByRole('dialog', { name: '村莊設定', exact: true })
        const destination = dialog.locator('[data-history-destination]')
        await expect(destination).toBeVisible()
        if (width === 1830) {
          await expect.poll(() => destination.evaluate(node => {
            const focused = document.activeElement
            if (!node.contains(focused)) return { focused: focused.getAttribute('aria-label') || focused.className }
            const box = focused.getBoundingClientRect()
            const panel = focused.closest('[role="tabpanel"]').getBoundingClientRect()
            return box.left >= 0 && box.right <= innerWidth && box.top >= Math.max(0, panel.top) &&
              box.bottom <= Math.min(innerHeight, panel.bottom) ? null :
                { top: box.top, bottom: box.bottom, panelTop: panel.top, panelBottom: panel.bottom }
          }), { message: stage + '焦點位於第一屏' }).toBeNull()
        }
        await check(page, dialog, '落點-' + stage, width)
        await button(dialog, '回到小野摘要').click()
        await expect(root).toBeVisible()
      }
    })
  })
}
