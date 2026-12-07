import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const { apiOrigin } = readE2eSettings(process.env)
const instant = '2026-12-05T16:50:00Z'
const student = { id: studentIdOf(1), seat: 1, name: '測試01' }
const group = { key: 'team', name: '合成小隊' }
const cases = [
  ['class.update_info', '改村莊基本資訊', [{ field: 'alias', before: '合成別名', after: '' }]],
  ['class.set_status', '封存這個班', [{ field: 'status', before: 'active', after: 'archived' }]],
  ['student.add', '新增村民', [{ field: 'name', after: student.name }]],
  ['student.update_profile', '改村民資料', [{ field: 'name', before: '測試02', after: student.name }]],
  ['student.set_enrollment', '改在學狀態', [{ field: 'enrollment_status', before: 'enrolled', after: 'home_study' }]],
  ['student.set_exempt_rules', '改自動免交規則', [{ field: 'exempt_rules', before: [], after: [{ keyword: '合成', taskType: '合成' }] }]],
  ['group.assign_students', '小隊分配', [{ field: 'group', student, before: null, after: group }]],
  ['group.save', '改小隊名稱與組長', [{ field: 'leader', before: null, after: student }]],
  ['announcement.save', '新增公告', [{ field: 'text', after: '合成公告' }]],
  ['announcement.remove', '移除公告', [{ field: 'removed', before: false, after: true }]],
  ['seating.save', '調整座位表', [{ field: 'seat', student, before: '1_1', after: null }]],
]

test('村莊摘要可展開十一種更正成員並顯示操作名稱', async ({ page }) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.clock.setFixedTime(new Date(instant))
  const members = cases.map(([type, , changes], index) => ({
    op_id: '合成操作' + index, type, changes,
    student: type.startsWith('student.') ? student : null,
    ...(type === 'group.assign_students' && { students: [student] }),
    ...(type === 'group.save' && { group }),
    ...(type.startsWith('announcement.') && { announcement: { id: '合成公告編號', text: '合成公告' } }),
    is_new: true, committed: true, result: 'correctable', can_undo: false, point_changes: [],
  }))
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
  await expect(table.locator(':scope > tbody > tr[data-agent-result] > td:nth-child(2) > :first-child'))
    .toHaveText(cases.map(([, label]) => label))
  await expect(table.getByText('記錄', { exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: /撤銷這筆|撤銷這批/ })).toHaveCount(0)
  await expect(card.getByRole('button', { name: /^前往更正：/ })).toHaveCount(11)
  for (const [index, target] of ['村莊基本資訊', '這個班的封存', ...Array(4).fill('1號 測試01'),
    '小隊分配', '合成小隊', '公告 合成公告', '公告 合成公告', '座位表'].entries()) {
    const row = table.locator(':scope > tbody > tr[data-agent-result]').nth(index)
    await expect(row.getByRole('button', { name: '前往更正：' + target, exact: true })).toBeVisible()
  }
  expect(errors).toEqual([])
})
