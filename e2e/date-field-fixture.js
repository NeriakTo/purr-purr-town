import process from 'node:process'
import { expect } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { enterCorrectionCheckin, todayCard } from './correction-checkin-fixture.js'

const { webOrigin, apiOrigin } = readE2eSettings(process.env)
export const isoDate = '2026-12-20'
export const shownDate = iso => iso.replaceAll('-', '/')
export const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
export const field = (root, name) => root.getByLabel(name, { exact: true })
export const calendar = page => page.locator('.ppt-date-calendar[role="dialog"]')
export const dialog = (page, name) => page.getByRole('dialog', { name, exact: true })
export const publishForm = page => page.locator('.ppt-today-form:not(.ppt-today-form--edit)')
export const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())

export async function rejectPeriodChange(page) {
  await page.context().route(new URL('/api/v2/ops', apiOrigin).href, async route => {
    const { ops } = route.request().postDataJSON()
    const receipts = ops.map(op => ({
      op_id: op.op_id, replayed: false, status: 'rejected', code: 'STALE_STATE', warning: null,
      warnings: [], changes: [], class_seq: null, committed_at: null,
      result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
    }))
    await route.fulfill({ json: { receipts, class_seq: 1, server_time: '2026-12-11T02:00:00Z' } })
  })
  await page.evaluate(() => window.__pptTest.board.loadConfirmed({ rows: [], token: 'a'.repeat(64) }))
}

export async function enterDatePage(page, { width = 1180, height = 820, rounds = [7] } = {}) {
  await page.setViewportSize({ width, height })
  const sample = await enterCorrectionCheckin(page, { rounds })
  await page.evaluate(async isoDate => {
    const { board } = window.__pptTest
    await board.loadConfirmed({ rows: [{
      entity: 'setting', key: { key: 'semesterPeriods' }, rev: 2,
      value: { value: { midterm: { start: isoDate, end: null }, final: { start: null, end: null } } },
    }, {
      entity: 'task', key: { task_id: 'synthetic-date-history' }, rev: 1,
      value: { title: '合成歷史任務', due_on: '2026-12-09', published_on: '2026-12-08', task_type: '作業', voided: false },
    }] })
  }, isoDate)
  return sample
}

export async function enterPublish(page) {
  await page.goto(webOrigin)
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(async () => {
    await window.__pptTest.demoClass.enter()
    window.__pptTest.shell.navigate('work')
  })
}

export async function openPublish(page) {
  await button(page, '發布新任務').click()
  return publishForm(page)
}

export async function openEdit(page) {
  await button(todayCard(page), '更多').click()
  await page.getByRole('menuitem', { name: '編輯', exact: true }).click()
  return dialog(page, '編輯')
}

export async function openRound(page, name = '改期限') {
  await button(todayCard(page), '更多').click()
  await page.getByRole('menuitemcheckbox', { name: '訂正追蹤', exact: true }).click()
  await button(page.locator('.ppt-correction-tracking'), /更多.*07.*第 1 輪/).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
  return dialog(page, name)
}

export async function openFunction(page, code, name) {
  await page.evaluate(code => window.__pptTest.shell.openFunction(code), code)
  const root = dialog(page, name)
  await expect(root).toBeVisible()
  return root
}

export async function openHistory(page) {
  const root = await openFunction(page, 'history', '村莊歷史')
  await button(root, '過期任務').click()
  return root
}

export async function calendarCorners(popover) {
  return popover.evaluate(node => {
    const { left, right, top, bottom } = node.getBoundingClientRect()
    const { clientWidth, clientHeight } = document.documentElement
    const inset = 8
    return {
      inside: left >= 8 && top >= 0 && right <= clientWidth - 8 && bottom <= clientHeight,
      corners: [[left + inset, top + inset], [right - inset, top + inset],
        [left + inset, bottom - inset], [right - inset, bottom - inset]]
        .map(([x, y]) => node.contains(document.elementFromPoint(x, y))),
    }
  })
}
