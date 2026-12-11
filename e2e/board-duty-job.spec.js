import { expect, test } from '@playwright/test'
import {
  actionRow, button, dutyJob, expand, firstJob, managementBatch, managementRows, retiredJob, thirdJob,
} from './agent-history-management-fixture.js'
import { boardQueue, dutyCard, enterDutyBoard, sentPayloads } from './board-duty-fixture.js'

test.use({ timezoneId: 'Asia/Taipei' })

const choose = card => button(card, '從現有選擇')
const selection = ['setting.set', { key: 'dutyJobId', value: firstJob.id }]
const retirementBatch = '合成停用職務'
const retirement = { batches: [managementBatch(retirementBatch, [retiredJob])] }
const reopenedJob = ['job.save', { job_id: dutyJob.id, title: dutyJob.title, salary: 11, cycle: 'weekly', category: 'other' }]

export async function reenableDutyJob(openHistory) {
  const root = await openHistory()
  const batch = await expand(root, retirementBatch)
  await button(actionRow(batch, '停用職務'), '前往更正：職務 合成值日生').click()
  const dialog = root.page().getByRole('dialog', { name: '村莊設定', exact: true })
  await button(dialog.locator('[data-history-destination]'), '重新啟用').click()
  await button(dialog, '儲存設定').click()
  await button(dialog, '回到小野摘要').click()
  await button(root, '關閉').click()
}

test('布告欄只列啟用職務，選擇後立即顯示值日卡與待送', async ({ page }) => {
  const { release } = await enterDutyBoard(page, { hold: true })
  const card = dutyCard(page)
  await expect(button(card, '一鍵建立')).toBeDisabled()
  await expect(choose(card)).toBeEnabled({ timeout: 3000 })
  await choose(card).click()
  await expect(card.locator('.ppt-board__jobs button')).toHaveText([firstJob.title, thirdJob.title])
  await button(card, firstJob.title).click()
  await expect(card.locator('strong').first()).toHaveText('今日值日生')
  await expect(card.getByRole('status')).toHaveText('待送')
  await expect(choose(card)).toHaveCount(0)
  expect(sentPayloads(await boardQueue(page))).toEqual([selection])
  release()
})

test('有職務存檔待送時仍能送出值日職務選擇', async ({ page }) => {
  const { openHistory, release } = await enterDutyBoard(page, { ...retirement, hold: true })
  await reenableDutyJob(openHistory)
  await expect.poll(async () => sentPayloads(await boardQueue(page))).toEqual([reopenedJob])
  const card = dutyCard(page)
  await expect(choose(card)).toBeEnabled({ timeout: 3000 })
  await choose(card).click()
  await expect(card.locator('.ppt-board__jobs button')).toHaveText([firstJob.title, thirdJob.title])
  await button(card, firstJob.title).click()
  await expect.poll(async () => sentPayloads(await boardQueue(page))).toEqual([reopenedJob, selection])
  release()
})

test('值日職務遭拒時回到設定並顯示存檔失敗', async ({ page }) => {
  const { sent } = await enterDutyBoard(page, { rejectSelection: true })
  const card = dutyCard(page)
  await expect(choose(card)).toBeEnabled({ timeout: 3000 })
  await choose(card).click()
  await button(card, firstJob.title).click()
  await expect(card.getByRole('alert')).toHaveText('值日職務沒有存')
  await expect(card.locator('strong')).toHaveText('值日生設定')
  expect(sentPayloads(sent)).toEqual([selection])
})

test('封存中的班停用兩個值日設定入口', async ({ page }) => {
  await enterDutyBoard(page, { rows: managementRows({ archived: true }) })
  const card = dutyCard(page)
  await expect(card.getByRole('status')).toHaveText('這個班已封存，不能再記')
  await expect(button(card, '一鍵建立')).toBeDisabled()
  await expect(choose(card)).toBeDisabled()
})

test('使用中的班沒有職務時顯示新增提示', async ({ page }) => {
  await enterDutyBoard(page, { rows: managementRows().filter(row => row.entity !== 'job') })
  const card = dutyCard(page)
  await expect(choose(card)).toBeEnabled({ timeout: 3000 })
  await choose(card).click()
  await expect(card.locator('p')).toHaveText('尚無職務，請先到設定中新增')
})
