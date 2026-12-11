import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const { apiOrigin } = readE2eSettings(process.env)
const instant = '2026-12-05T16:50:00Z'
const student = { id: studentIdOf(1), seat: 1, name: '測試01' }
const cases = [
  ['payroll.run', '發放薪資', [{ entity: 'account', key: { student_id: student.id }, prev_rev: 1, rev: 2 }]],
  ['duty.pay', '發放值日薪資', [{ entity: 'account', key: { student_id: student.id }, prev_rev: 2, rev: 3 }]],
  ['job.save', '新增職務', [{ field: 'title', after: '合成職務' }]],
  ['job.save', '改職務', [{ field: 'salary', before: 3, after: 5 }]],
  ['job.retire', '停用職務', [{ field: 'disabled', before: false, after: true }]],
  ['job.set_assignees', '指派村民', [{ field: 'assignees', before: [], after: [student] }]],
  ['duty.set', '設定值日生', [{ field: 'roster', before: [], after: [student] }]],
  ['rule.save', '新增規則', [{ field: 'name', after: '合成規則' }]],
  ['rule.save', '改規則', [{ field: 'amount', before: 1, after: 3 }]],
  ['rule.retire', '停用規則', [{ field: 'disabled', before: false, after: true }]],
  ['setting.set', '改任務類型', [{ field: 'taskTypes', before: [], after: ['合成任務'] }]],
]

test('既有摘要可展開職務規則設定值日與薪資成員並顯示動作', async ({ page }) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.setFixedTime(new Date(instant))
  const members = cases.map(([type, , changes], index) => {
    const canUndo = index < 2
    return {
      op_id: '合成操作' + index, type, changes, student: null,
      ...(canUndo && { students: [student], paid: [{ student, job: null, amount: 5 }],
        skipped_counts: { already_paid: 0, legacy_period: 0, duty_job: 0 } }),
      ...((type === 'duty.set' || type === 'duty.pay') && { date: '2026-12-06' }),
      ...(type === 'payroll.run' && { jobs: [{ id: '合成職務編號', title: '合成職務' }] }),
      ...(type.startsWith('job.') && { job: { id: '合成職務編號', title: '合成職務' } }),
      ...(type.startsWith('rule.') && { rule: { id: '合成規則編號', name: '合成規則' } }),
      ...(type === 'setting.set' && { setting: { key: 'taskTypes' } }),
      is_new: true, committed: true, result: canUndo ? 'committed' : 'correctable', can_undo: canUndo, point_changes: [],
    }
  })
  const batch = {
    batch_id: '合成村莊批次', created_at: instant, effective_at: instant, op_count: members.length,
    pending_held: false, undone: false, members, seats: [1],
  }
  await page.route(apiOrigin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json: { server_time: instant, ...json } })
    if (path.endsWith('/read/classes')) return reply({ classes: [] })
    if (!path.endsWith('/read/state') && !path.endsWith('/read/changes')) return route.abort()
    return reply({
      class_id: body.class_id, class_seq: 1, rows: DEMO_ROWS, payroll: [], legacy_effects: [],
      agent_batches: body.class_id === DEMO_SCOPE.classId ? [batch] : [],
      ...(path.endsWith('/state')
        ? { operations: { items: [], next: null }, transactions: { items: [], next: null } }
        : { full: false, since_seq: body.since_seq, operations: [], transactions: [] }),
    })
  })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await page.evaluate(async () => {
    const { demoClass, board, shell } = window.__pptTest
    await demoClass.enter()
    await board.loadConfirmed({ rows: [], token: 'a'.repeat(64) })
    shell.navigate('work')
  })
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="history"]:visible').click()
  const card = page.getByRole('dialog', { name: '村莊歷史', exact: true }).locator('[data-agent-batch="合成村莊批次"]')
  await card.getByRole('button', { name: /展開/ }).click()
  const table = card.getByRole('table', { name: '逐筆明細' })
  await expect(table.locator(':scope > tbody > tr[data-agent-result] > td:nth-child(2) > span:first-child'))
    .toHaveText(cases.map(([, label]) => label))
  await expect(table.getByText('記錄', { exact: true })).toHaveCount(0)
  expect(errors).toEqual([])
})
