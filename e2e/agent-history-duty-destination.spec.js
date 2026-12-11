import { expect, test } from '@playwright/test'
import { diff, member } from './agent-history-classroom-fixture.js'
import {
  actionRow, agentRows, button, expand, firstJob, managementBatch, managementRows, roster, settingMember, student, today, yesterday,
} from './agent-history-management-fixture.js'
import { boardQueue, dutyCard, enterDutyBoard, sentPayloads } from './board-duty-fixture.js'
import { checkDutyLayout, dutyViewports } from './board-duty-layout.js'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'

test.use({ timezoneId: 'Asia/Taipei' })

const batchId = '合成值日批次'
const original = card => card.locator('.ppt-history-original')
const reset = card => button(card, '重新設定')
const field = card => card.getByRole('textbox', { name: '值日生座號', exact: true })
const forward = root => button(root, '前往更正：今日值日生')
const priorEmpty = member('duty.set', [diff('roster', [], [student(6)])], { date: today })

export function dutyDestinationRows({ noJob, empty, archived } = {}) {
  return managementRows({ archived, extraRows: [
    { entity: 'setting', key: { key: 'dutyJobId' }, rev: 2, value: { value: noJob ? null : firstJob.id } },
    ...(empty ? [{ entity: 'duty', key: { date: today }, rev: 2, value: { student_ids: [] } }] : []),
  ] })
}

async function openDutyHistory(page, { section, rows = dutyDestinationRows(), records = [roster(today)], ...options } = {}) {
  const fixture = await enterDutyBoard(page, { ...options, section, rows, batches: [managementBatch(batchId, records)] })
  const root = await fixture.openHistory()
  return { ...fixture, root, batch: await expand(root, batchId) }
}

async function expectDestination(page, focus, text) {
  const card = dutyCard(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, '回到小野摘要')).toHaveCount(0)
  await expect(focus(card)).toBeFocused()
  await expect(card).toHaveAttribute('data-history-destination', '')
  await expect(original(card)).toHaveText(text)
  return card
}

async function expectNormalCard(card) {
  await expect(card).toBeVisible()
  await expect(card.locator('.ppt-history-original')).toHaveCount(0)
  expect(await card.getAttribute('data-history-destination')).toBeNull()
  expect(await card.evaluate(node => node.contains(document.activeElement))).toBe(false)
}

test('從工作頁更正今日名單，送出原座號後清除原值與外框', async ({ page }) => {
  const { batch, release } = await openDutyHistory(page, { hold: true,
    records: [roster(today), roster(yesterday), settingMember('dutyJobId')] })
  const [, past] = await agentRows(batch).all()
  await expect(past.locator('td').nth(2)).toHaveText('可更正')
  await expect(past.getByRole('button')).toHaveCount(0)
  const setting = actionRow(batch, '改值日職務')
  await expect(setting.locator('td').nth(2)).toHaveText('可更正')
  await expect(setting.getByRole('button')).toHaveCount(0)
  await expect(forward(batch)).toHaveText('前往更正', { timeout: 3000 })
  await forward(batch).click()
  const card = await expectDestination(page, reset, '小野修改前：值日生 5號 測試05')
  await expect(card.locator('.ppt-board__duty-head + p')).toHaveText('小野修改前：值日生 5號 測試05')
  await reset(card).click()
  await field(card).fill('5')
  await button(card, '確定').click()
  await expect(original(card)).toHaveCount(0)
  expect(await card.getAttribute('data-history-destination')).toBeNull()
  await expect.poll(async () => sentPayloads(await boardQueue(page))).toEqual([
    ['duty.set', { date: today, student_ids: [student(5).id] }],
  ])
  release()
})

test('地圖頁的更正切到工作頁，重整或再切回只顯示平常值日卡', async ({ page }) => {
  const { batch } = await openDutyHistory(page, { section: 'map' })
  await expect(dutyCard(page)).toHaveCount(0)
  await expect(forward(batch)).toBeVisible({ timeout: 3000 })
  await forward(batch).click()
  const card = await expectDestination(page, reset, '小野修改前：值日生 5號 測試05')
  await page.evaluate(() => window.__pptTest.shell.navigate('map'))
  await expect(card).toHaveCount(0)
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expectNormalCard(card)

  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await expectNormalCard(card)
})

for (const [label, options, focus] of [
  ['空名單', { empty: true }, field],
  ['沒有值日職務', { noJob: true }, card => card],
  ['封存班', { archived: true }, card => card],
]) {
  test(label + '的今日名單更正焦點落在可操作的位置', async ({ page }) => {
    const { batch } = await openDutyHistory(page, { rows: dutyDestinationRows(options),
      records: [options.empty ? priorEmpty : roster(today)] })
    await expect(forward(batch)).toBeVisible({ timeout: 3000 })
    await forward(batch).click()
    const card = await expectDestination(page, focus, '小野修改前：值日生 ' + (options.empty ? '未設定' : '5號 測試05'))
    if (options.archived) await expect(card.getByRole('status')).toHaveText('這個班已封存，不能再記')
  })
}

test('午夜即時擋下舊按鈕，一分鐘內移除更正入口', async ({ page }) => {
  const dateTime = today + 'T23:59:50+08:00'
  await page.clock.install({ time: new Date(dateTime) })
  const { batch, root } = await openDutyHistory(page, { dateTime })
  await expect(forward(batch)).toBeVisible({ timeout: 3000 })
  await page.clock.setFixedTime(new Date('2026-12-09T00:00:01+08:00'))
  await forward(batch).click()
  await expect(root).toBeVisible()
  await expect(dutyCard(page)).not.toHaveAttribute('data-history-destination', '')
  await page.clock.fastForward(60_000)
  const row = actionRow(batch, '設定值日生')
  await expect(row.locator('td').nth(2)).toHaveText('可更正')
  await expect(row.getByRole('button')).toHaveCount(0)
})

for (const [width, height] of dutyViewports) {
  for (const empty of [false, true]) {
    const stage = empty ? '更正落點空名單' : '更正落點有名單'
    test(`${width}×${height} ${stage}符合外觀基準`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      const { batch } = await openDutyHistory(page, {
        rows: dutyDestinationRows({ empty }), records: [empty ? priorEmpty : roster(today)],
        section: width === 390 ? 'work' : 'map',
      })
      await forward(batch).click()
      const card = await expectDestination(page, empty ? field : reset,
        '小野修改前：值日生 ' + (empty ? '未設定' : '5號 測試05'))
      await checkDutyLayout(page, card, stage, width, true)
    })
  }
}
