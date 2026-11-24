import { expect, test } from '@playwright/test'
import { completionRate, ratePercent } from '../src/revamp/work/completion-rate.js'

// 工作畫面頁首的達成率：經測試入口造今天截止的作業與繳交，頁首的百分比與填色等於純函式算出的值；
// 建一筆改繳交狀態的待送後，跟著變成預估後的值。整個過程不向外發請求（測試建置沒設後端網址，送出迴圈不啟動）。
const READY = '.ppt-app[data-app-status="ready"]'
const VALUE = '.ppt-work-topbar__rate-value'
const BAR = '.ppt-work-topbar__bar'
const FILL = '.ppt-work-topbar__fill'

async function openWorkPage(page) {
  await page.setViewportSize({ width: 1180, height: 820 })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.shell && window.__pptTest?.workPage))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('[data-page="work"]')).toHaveCount(1)
  return pageErrors
}

// 填色寬度換算回比例：填色寬 ÷ 進度條框內寬。
const fillRatio = page => page.evaluate(([barSelector, fillSelector]) => {
  const bar = document.querySelector(barSelector)
  const fill = document.querySelector(fillSelector)
  return { fill: fill.getBoundingClientRect().width, inner: bar.clientWidth }
}, [BAR, FILL])

async function expectRate(page, rate) {
  await expect(page.locator(VALUE)).toHaveText(`${ratePercent(rate)}%`)
  const { fill, inner } = await fillRatio(page)
  const expected = (rate === 'no-tasks' ? 0 : rate) * inner
  expect(Math.abs(fill - expected), `填色 ${fill}，預期 ${expected}`).toBeLessThanOrEqual(1)
}

test('沒有作業時是 0%，填色寬 0', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  await expectRate(page, 'no-tasks')
  expect(pageErrors).toEqual([])
})

test('三份今天截止的作業：百分比等於純函式算出的值，填色寬度換算回比例相差不超過 1 像素；建一筆改繳交狀態的待送後跟著變', async ({ page, baseURL }) => {
  const urls = []
  page.on('request', request => urls.push(request.url()))
  const pageErrors = await openWorkPage(page)
  const seeded = await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([
    { counts: { on_time: 12, late: 3, makeup: 2, missing: 2, leave: 1, exempt: 1, inactive: 1, none: 1 } },
    { counts: { on_time: 7, late: 1, leave: 2, missing: 4 } },
    { counts: { on_time: 20, exempt: 2, none: 2 } },
  ]))
  const rows = { tasks: seeded.tasks, submissions: seeded.submissions, students: seeded.students, date: seeded.date }
  const before = completionRate(rows)
  expect(typeof before).toBe('number')
  await expectRate(page, before)

  // 第二份作業第一位待收的村民改成準時：建一筆待送（還沒送出），頁首照預估後的值重算
  const target = seeded.submissions.find(row => row.key.task_id === seeded.tasks[1].key.task_id && row.value.status === 'pending' && row.value.assignment_active)
  expect(target).toBeDefined()
  await page.evaluate(input => window.__pptTest.workPage.setSubmissionStatus(input),
    { taskId: target.key.task_id, studentId: target.key.student_id, status: 'on_time' })
  await expect(page.locator('[data-sync-kind]')).toHaveAttribute('data-sync-kind', 'q')
  const projected = completionRate({
    ...rows,
    submissions: rows.submissions.map(row => (row === target ? { ...row, value: { ...row.value, status: 'on_time' } } : row)),
  })
  expect(ratePercent(projected)).not.toBe(ratePercent(before))
  await expectRate(page, projected)

  const origin = new URL(baseURL).origin
  expect(urls.filter(url => !url.startsWith('data:') && !url.startsWith('blob:') && new URL(url).origin !== origin)).toEqual([])
  expect(pageErrors).toEqual([])
})

test('作廢與別天截止的作業不算進頁首的達成率', async ({ page }) => {
  await openWorkPage(page)
  const seeded = await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([
    { counts: { on_time: 5, missing: 20 } },
    { counts: { on_time: 25 }, voided: true },
    { counts: { on_time: 25 }, dueOn: '2000-01-01' },
  ]))
  const rate = completionRate({ ...seeded })
  expect(ratePercent(rate)).toBe(20)
  await expectRate(page, rate)
})
