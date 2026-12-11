import process from 'node:process'
import { expect } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { skipDefaultDemoTasks } from './demo-fixture.js'

export const { webOrigin } = readE2eSettings(process.env)
export const title = '合成國語作業'
export const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
export const seat = (root, number) => button(root, new RegExp('^' + number + ' 號 '))
export const todayCard = page => page.locator('.ppt-today-card').filter({ hasText: title })
export const checkinCard = (page, number) => page.locator('[data-checkin-student="' + studentIdOf(number) + '"]')

export async function enterCorrectionCheckin(page, { counts = {}, homeBefore = [], homeAfter = [], rounds = [], marks = {} } = {}) {
  await page.clock.setFixedTime(new Date('2026-12-11T02:00:00.000Z'))
  await skipDefaultDemoTasks(page)
  await page.goto(webOrigin)
  await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
  const ids = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [index + 1, studentIdOf(index + 1)]))
  const sample = await page.evaluate(async ({ title, counts, homeBefore, homeAfter, rounds, marks, ids }) => {
    const { board, demoClass, plaza, shell, workPage } = window.__pptTest
    await demoClass.enter()
    for (const seat of homeBefore) await plaza.updateStudent(seat, { enrollment_status: 'home_study' })
    const sample = await workPage.seedTodayTasks([{ title, counts }])
    for (const seat of homeAfter) await plaza.updateStudent(seat, { enrollment_status: 'home_study' })
    const taskId = sample.tasks[0].key.task_id
    const rows = Object.entries(marks).map(([seat, status]) => {
      const row = sample.submissions.find(item => item.key.student_id === ids[seat])
      return { ...row, rev: row.rev + 1, value: { ...row.value, status } }
    })
    for (const seat of rounds) {
      rows.push({
        entity: 'correction', key: { correction_id: crypto.randomUUID() }, rev: 1,
        value: { task_id: taskId, student_id: ids[seat], status: 'returned', round: 1, note: null, due_on: null },
      })
    }
    if (rows.length) await board.loadConfirmed({ rows })
    shell.navigate('work')
    return sample
  }, { title, counts, homeBefore, homeAfter, rounds, marks, ids })
  await expect(todayCard(page)).toBeVisible()
  return { ...sample, taskId: sample.tasks[0].key.task_id }
}

export async function correctionMenu(page) {
  await button(todayCard(page), '更多').click()
  return page.getByRole('menuitem', { name: '標記要訂正', exact: true })
}

export const correctionDialog = page => page.getByRole('dialog', { name: '標記要訂正', exact: true })

export async function openCorrection(page) {
  await (await correctionMenu(page)).click()
  return correctionDialog(page)
}

export async function openCheckin(page) {
  await todayCard(page).locator('.ppt-today-card__body').click()
  const root = page.locator('.ppt-checkin')
  await expect(root.getByRole('heading', { name: '點收：' + title, exact: true })).toBeVisible()
  return root
}
