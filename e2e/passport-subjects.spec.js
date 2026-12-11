import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { DEMO_ROWS, DEMO_SCOPE, FIRST, NOW, button, enter, openCard, passport, queue, student, tab } from './passport-fixture.js'

test('護照保留清單外科目，未改集合不送出，新增照畫面順序', async ({ page }) => {
  await enter(page, { rows: [student(1, { exempt_subjects: ['合成舊科目'] })] })
  await openCard(page)
  await tab(page, '編輯資料').click()
  const dialog = passport(page)
  const subjects = dialog.locator('[data-exempt-subject]')
  const old = button(dialog, '合成舊科目')
  const save = button(dialog, '儲存變更')
  await expect(subjects).toHaveText(['國語', '數學', '英語', '社會', '自然', '合成舊科目'])
  await expect(old).toHaveAttribute('aria-pressed', 'true')
  await old.click()
  await expect(old).toHaveAttribute('aria-pressed', 'false')
  await old.click()
  await expect(save).toBeDisabled()
  expect((await queue(page)).pending).toEqual([])
  await button(dialog, '數學').click()
  await button(dialog, '國語').click()
  await save.click()
  await expect.poll(async () => (await queue(page)).pending.map(({ type, payload, expect: version }) => ({ type, payload, expect: version }))).toEqual([{
    type: 'student.set_exempt_subjects', expect: { rev: 2 }, payload: { student_id: FIRST, subjects: ['國語', '數學', '合成舊科目'] },
  }])
})

test('沒存成的科目可回填草稿，保留確認值並重新編輯', async ({ page, context }) => {
  const { apiOrigin } = readE2eSettings(process.env)
  const pupil = student(1, { exempt_subjects: ['社會'] })
  const sent = []
  await context.route(apiOrigin + '/api/v2/**', async route => {
    const endpoint = new URL(route.request().url()).pathname
    const base = { server_time: NOW, class_id: DEMO_SCOPE.classId, class_seq: 1 }
    if (endpoint.endsWith('/ops')) {
      const { ops } = route.request().postDataJSON()
      sent.push(...ops)
      return route.fulfill({ json: { ...base, receipts: ops.map(op => ({
        op_id: op.op_id, status: 'rejected', code: 'STALE_STATE', replayed: false, warnings: [], committed_at: null,
        class_seq: null, changes: [], current: { rev: pupil.rev, value: pupil.value },
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
      })) } })
    }
    if (endpoint.endsWith('/state')) return route.fulfill({ json: {
      ...base, rows: DEMO_ROWS.map(row => row.entity === 'student' && row.key.student_id === FIRST ? pupil : row),
      legacy_effects: [], payroll: [], agent_batches: [], transactions: { items: [], next: null }, operations: { items: [], next: null },
    } })
    if (endpoint.endsWith('/changes')) return route.fulfill({ json: {
      ...base, full: false, since_seq: route.request().postDataJSON().since_seq,
      rows: [], legacy_effects: [], payroll: [], agent_batches: [], transactions: [], operations: [],
    } })
    return route.abort()
  })
  await enter(page, { rows: [pupil], token: 'a'.repeat(64) })
  await openCard(page)
  await tab(page, '編輯資料').click()
  const dialog = passport(page)
  const selected = dialog.locator('[data-exempt-subject][aria-pressed="true"]')
  await expect(selected).toHaveText(['社會'])
  await button(dialog, '英語').click()
  await button(dialog, '儲存變更').click()
  await expect(dialog.getByText(/^不用交的科目 · 沒存成/)).toBeVisible()
  await expect(selected).toHaveText(['社會'])
  await button(dialog, '重新編輯沒存成的變更').click()
  await expect(selected).toHaveText(['英語', '社會'])
  await expect(button(dialog, '儲存變更')).toBeEnabled()
  expect(sent.map(({ type, payload }) => ({ type, payload }))).toEqual([
    { type: 'student.set_exempt_subjects', payload: { student_id: FIRST, subjects: ['英語', '社會'] } },
  ])
})
