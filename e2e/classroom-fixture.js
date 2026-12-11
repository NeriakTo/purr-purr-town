import { expect } from '@playwright/test'
import { DAY, enter, NOW, openCard, row, student, studentIdOf, submission, task } from './passport-fixture.js'
import { bank, loadPassbook, seed } from './passbook-fixture.js'

export const assignment = '合成自然觀察記錄練習作業'
const pupil = '晨曦松果'
const screen = page => page.locator('.ppt-student-mode')
const mark = (page, seat) => page.locator('[data-checkin-student="' + studentIdOf(seat) + '"] .ppt-checkin-card__mark')

export async function startCheckin(page, { marked = false } = {}) {
  await enter(page, { rows: [], effects: [], operations: [] })
  const taskId = await page.evaluate(async ({ assignment, pupil }) => {
    const { studentMode, plaza, workPage } = window.__pptTest
    await plaza.updateStudent(1, { name: pupil })
    const { submissions, tasks } = await workPage.seedTodayTasks([{ title: assignment }])
    await studentMode.writeRows([
      { ...submissions[5], rev: submissions[5].rev + 1, value: { ...submissions[5].value, status: 'on_time' } },
      { entity: 'setting', key: { key: 'currency' }, rev: 3, value: { value: { base: { name: '星星幣' } } } },
      { entity: 'rule', key: { rule_id: '合成缺交扣分' }, rev: 3,
        value: { kind: 'event', event: 'submission.missing', disabled: false, amount: -10 } },
      { entity: 'rule', key: { rule_id: '合成遲交扣分' }, rev: 3,
        value: { kind: 'event', event: 'submission.late', disabled: false, amount: -5 } },
    ])
    return tasks[0].key.task_id
  }, { assignment, pupil })
  await page.locator('.ppt-today-card__body').filter({ hasText: assignment }).click()
  if (marked) {
    for (const seat of [1, 2, 3]) {
      await mark(page, seat).click()
    }
    await page.locator('.ppt-checkin-footer').getByRole('button', { name: '遲交', exact: true }).click()
    await mark(page, 4).click()
  }
  return taskId
}

export async function openStudentCheckin(page, { useEntry = false } = {}) {
  await page.clock.setFixedTime(new Date(NOW))
  await page.goto('./?demo=1')
  await page.locator('.ppt-map-topbar').getByRole('button', { name: '進入小鎮', exact: true }).click()
  await page.evaluate(async assignment => {
    const { plaza, workPage } = window.__pptTest
    await plaza.updateStudent(1, { name: '晨曦松果' })
    await workPage.seedTodayTasks([{ title: assignment }])
  }, assignment)
  if (useEntry) {
    await page.getByRole('button', { name: '學生點收', exact: true }).click()
    const setup = page.getByRole('alertdialog', { name: '先設一組老師密碼', exact: true })
    await setup.getByLabel('老師密碼', { exact: true }).fill('2468')
    await setup.getByLabel('再輸入一次', { exact: true }).fill('2468')
    await setup.getByRole('button', { name: '設好並進入', exact: true }).click()
  } else await page.evaluate(() => window.__pptTest.studentMode.enter())
  await expect(screen(page).getByRole('heading', { name: '學生點收', exact: true })).toBeVisible()
}

export async function openClassroomPassport(page, seat = 1, { forScreenshots = false } = {}) {
  const rows = [
    ...seed.rows.map(entry => {
      const { title, name, product_name: product } = entry.value
      return { ...entry, value: { ...entry.value,
        ...(title ? { title: '合成' + title } : {}),
        ...(name ? { name: '合成' + name } : {}),
        ...(product ? { product_name: '合成' + product } : {}),
      } }
    }),
    student(1, { name: pupil }), bank(1520, 3), task('synthetic', assignment, DAY), submission('synthetic', 'on_time'),
    row('setting', { key: 'currency' }, { value: { base: { name: '星星幣' } } }, 3),
  ]
  const screenshotNotes = {
    'buy-unmatched': '道具交易', manual: '觀察紀錄', change: '核對', opening: '期初調整',
    unmatched: '作業扣分', indirect: '社會習作', hidden: '歷史扣分',
  }
  const transactions = seed.transactions
    .filter(entry => !forScreenshots || Object.hasOwn(screenshotNotes, entry.transaction_id))
    .map(entry => ({ ...entry, reason: '合成' + (forScreenshots ? screenshotNotes[entry.transaction_id] : entry.reason) }))
  if (forScreenshots) {
    const opening = transactions.find(entry => entry.transaction_id === 'opening')
    opening.amount = 1520 - transactions.reduce((sum, entry) => sum + (entry === opening ? 0 : entry.amount), 0)
    transactions.find(entry => entry.transaction_id === 'indirect').chain_broken = true
  }
  await enter(page, { rows, effects: [], operations: [] })
  await loadPassbook(page, { rows, transactions })
  await openCard(page, seat)
}

