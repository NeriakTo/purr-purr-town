import { expect, test } from '@playwright/test'
import { expectCheckinReturn } from './checkin-fixture.js'
import { DEMO_REVIEW_SCOPE, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const review = './?demo=1&scenario=review'
const task = page => page.locator('.ppt-today-card__body')
const rate = page => page.locator('.ppt-work-topbar__rate-value')
const first = page => page.locator(`[data-checkin-student="${studentIdOf(1)}"]`)
const inspect = (page, scope = DEMO_REVIEW_SCOPE) =>
  page.evaluate(scope => window.__pptTest.studentMode.inspect(scope), scope)

test.use({ timezoneId: 'Asia/Taipei' })

async function work(page) {
  await page.locator('.ppt-map-topbar').getByRole('button', { name: '進入小鎮', exact: true }).click()
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
}

async function openCheckin(page) {
  await task(page).click()
  await expect(page.locator('[data-checkin-student]')).toHaveCount(25)
}

function observeNetwork(page, baseURL) {
  const requests = []
  const web = new URL(baseURL).origin
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin !== web || url.pathname.startsWith('/api/') || request.method() !== 'GET') {
      requests.push(`${request.method()} ${url.pathname}`)
    }
  })
  return requests
}

for (const [width, height] of [[1180, 820], [1440, 900], [390, 844]]) {
  test(`${width} 寬：今日卡、老師點收與 01 存摺從正常畫面讀取`, async ({ page, baseURL }, testInfo) => {
    const requests = observeNetwork(page, baseURL)
    await page.setViewportSize({ width, height })
    await page.goto(review)
    await work(page)
    await expect(task(page)).toHaveCount(1)
    await expect(task(page)).toContainText('待收 20')
    await expect(task(page)).toContainText('完成 5/25')
    await expect(rate(page)).toHaveText('20%')
    expect(await inspect(page)).toMatchObject({ queue: [], attention: [] })
    await page.screenshot({ path: testInfo.outputPath(`${width}-工作畫面.png`), animations: 'disabled' })
    await openCheckin(page)
    await first(page).getByRole('button', { name: /護照/ }).click()
    const assets = page.locator('.ppt-passport-assets dd').first()
    await expect(assets).toHaveText('1,280')
    await page.getByRole('tab', { name: '存摺與操作' }).click()
    const table = page.getByRole('table', { name: '交易紀錄' })
    await expect(table.locator('.ppt-passbook-amount')).toHaveText(['-20', '+30', '+1,270'])
    await expect(table.locator('span.ppt-passbook-balance[role="cell"]')).toHaveText(['1,280', '1,300', '1,270'])
    await table.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`${width}-存摺.png`), animations: 'disabled' })
    expect(await inspect(page)).toMatchObject({ queue: [], attention: [] })
    expect(requests).toEqual([])
  })
}

test('兩分頁、重載及跨午夜保留原交易和點收草稿，隔天只播一份新作業', async ({ page, context }) => {
  const day = new Date('2026-11-28T23:58:00+08:00')
  const second = await context.newPage()
  await Promise.all([page.clock.install({ time: day }), second.clock.install({ time: day })])
  await Promise.all([page.goto(review), second.goto(review)])
  await Promise.all([work(page), work(second)])
  await openCheckin(page)
  await first(page).locator('.ppt-checkin-card__mark').click()
  await expect(first(page).locator('.ppt-checkin-card__mark')).toHaveAttribute('aria-pressed', 'true')
  const original = await inspect(page)
  await page.reload()
  await work(page)
  await expect(task(page)).toContainText('點收到一半，已標 1 人')
  const after = await inspect(second)
  expect(after.rows.filter(row => row.entity === 'task')).toHaveLength(1)
  expect(after.transactions).toHaveLength(25)
  expect(after.transactions).toEqual(original.transactions)
  await Promise.all([page.clock.fastForward(180_000), second.clock.fastForward(180_000)])
  await expect.poll(async () => (await inspect(page)).rows.filter(row => row.entity === 'task').map(row => row.value.due_on))
    .toEqual(['2026-11-28', '2026-11-29'])
  await expect(task(page)).toHaveCount(1)
  await expect(task(page)).toContainText('完成 5/25')
  await expect(rate(page)).toHaveText('20%')
  const next = await inspect(page)
  expect(next.transactions).toEqual(original.transactions)
  expect(next.operations).toEqual(original.operations)
  await page.locator('.ppt-journal__title button').click()
  await page.locator('[data-date="2026-11-28"]').click()
  await expect(task(page)).toContainText('點收到一半，已標 1 人')
})

test('只給 scenario 時不進班，明示舊網址與 enter() 都回舊空班', async ({ page }) => {
  const defaultTitles = ['國語習作 第 3 課', '數學習作 p.12']
  await page.goto('./?scenario=review')
  await page.waitForFunction(() => Boolean(window.__pptTest))
  expect((await inspect(page)).rows).toEqual([])
  expect((await inspect(page, DEMO_SCOPE)).rows).toEqual([])
  await page.goto(review)
  await work(page)
  await expect(rate(page)).toHaveText('20%')
  await page.goto('./?demo=1')
  await work(page)
  await expect(rate(page)).toHaveText('0%')
  await expect(task(page).locator('.ppt-today-card__name')).toHaveText(defaultTitles)
  const legacy = await inspect(page, DEMO_SCOPE)
  expect(legacy.transactions).toEqual([])
  expect(legacy.rows.filter(row => row.entity === 'task').map(row => row.value.title).sort())
    .toEqual(defaultTitles)
  await page.goto(review)
  await work(page)
  await expect(rate(page)).toHaveText('20%')
  expect(await page.evaluate(() => window.__pptTest.demoClass.enter())).toEqual(DEMO_SCOPE)
  await work(page)
  await expect(rate(page)).toHaveText('0%')
  expect((await inspect(page)).transactions).toHaveLength(25)
})

test('點收完成走真佇列，保留待送且沒有網路寫入或正式收據', async ({ page, baseURL }, testInfo) => {
  const requests = observeNetwork(page, baseURL)
  await page.goto(review)
  await work(page)
  await openCheckin(page)
  await first(page).locator('.ppt-checkin-card__mark').click()
  await page.locator('.ppt-checkin-footer').getByRole('button', { name: '完成點收' }).click()
  await expect(page.locator('.ppt-checkin')).toHaveCount(0)
  await expectCheckinReturn(page, task(page))
  await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('待送 20')
  const local = await inspect(page)
  expect(local.queue).toHaveLength(20)
  expect(local.queue.map(op => [op.type, op.status, op.attempts ?? 0]))
    .toEqual(Array.from({ length: 20 }, () => ['submission.set_status', 'queued', 0]))
  expect(local.attention).toEqual([])
  expect(local.operations).toHaveLength(25)
  await page.reload()
  await work(page)
  await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName('待送 20')
  await page.screenshot({ path: testInfo.outputPath('完成點收-待送.png'), animations: 'disabled' })
  expect((await inspect(page)).queue).toEqual(local.queue)
  expect(requests).toEqual([])
})
