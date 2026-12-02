import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../../scripts/e2e/settings.js'
import { record, startStudent, stopStudent } from '../confirmation-fixture.js'
import { taskRow } from '../passport-fixture.js'
import { button, cardButton, origins, password } from '../teacher-entry-fixture.js'

const settings = readE2eSettings(process.env)

test.use({ timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 } })

test('學生及老師正式入口的繳交、扣分、每日獎勵及沖回逐步一致', async ({ page, request }) => {
  test.setTimeout(60_000)
  expect(origins().api.origin).toBe(settings.apiOrigin)
  const label = '直記驗收班'
  const title = '直記驗收作業'
  const classId = randomUUID()
  const taskId = randomUUID()
  const [studentId, teacherTarget] = [randomUUID(), randomUUID()]
  const headers = { origin: settings.webOrigin }
  const server = async (path, data) => {
    const response = await request.post(settings.apiOrigin + '/api/v2/' + path, { data, headers })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const passcode = process.env.PPT_E2E_TEACHER_PASSWORD
  const login = await server('auth/login', { name: settings.teacherName, passcode })
  headers.authorization = 'Bearer ' + login.token
  const today = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Asia/Taipei' }).format(new Date(login.server_time))
  const operation = (type, payload) => ({ op_id: randomUUID(), class_id: classId, type, payload })
  const seed = await server('ops', { class_id: classId, v: 1, ops: [
    operation('class.create', { class_id: classId, name: label, teacher_name: '測試老師', alias: '', school_year: '115', student_count: 2,
      student_ids: [studentId, teacherTarget] }),
    operation('task.create', { task_id: taskId, title, task_type: '作業', published_on: today, due_on: today }),
  ] })
  expect(seed.receipts.map(item => item.code)).toEqual(['OK', 'OK'])

  const exchange = async (action, id, state) => {
    const response = page.waitForResponse(reply => {
      if (!reply.url().endsWith('/api/v2/ops')) return false
      const body = reply.request().postDataJSON()
      return body?.ops?.some(op => op.payload?.student_id === id && op.payload?.status === state)
    })
    await action()
    const reply = await response
    const { ops, checkin_round } = reply.request().postDataJSON()
    const sent = ops.find(op => op.payload.student_id === id)
    expect(sent).toMatchObject({ type: 'submission.set_status', payload: { task_id: taskId, student_id: id, status: state } })
    expect(sent.payload).not.toHaveProperty('only_if_no_proposal')
    expect(checkin_round).toBeUndefined()
    const receipt = (await reply.json()).receipts.find(item => item.op_id === sent.op_id)
    expect(receipt).toMatchObject({ status: 'committed' })
    const { rows } = await server('read/state', { class_id: classId })
    const updated = rows.find(row => row.entity === 'submission' && row.key.task_id === taskId && row.key.student_id === id)
    expect(updated.value.status).toBe(state)
    expect(rows.some(row => row.entity === 'confirmation')).toBe(false)
    const account = rows.find(row => row.entity === 'account' && row.key.student_id === id)
    const changes = receipt.changes.filter(row => row.entity === 'submission')
      .map(row => [row.prev_rev, row.rev, row.prev_value.status, row.value.status])
    return {
      rev: updated.rev, balance: account.value.balance, changes,
      added: receipt.result.effects_added.map(effect => [effect.event, effect.amount]),
      reversed: receipt.result.effects_reversed.map(effect => [effect.event, effect.effective_amount]),
    }
  }

  await page.goto('./')
  await page.getByLabel('老師名稱', { exact: true }).fill(settings.teacherName)
  await password(page).fill(passcode)
  await button(page, '登入').click()
  await cardButton(page, label).click()
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  await startStudent(page)

  const decisions = [['缺交', 'missing'], ['準時', 'on_time'], ['遲交', 'late'], ['收回', 'pending']]
  const studentEvidence = []
  for (const [mode, status] of decisions) {
    studentEvidence.push(await exchange(() => record(page, 1, { mode }), studentId, status))
  }
  await stopStudent(page)
  await page.locator('.ppt-today-card__body').filter({ hasText: title }).click()
  const card = page.locator('[data-checkin-student="' + teacherTarget + '"]')
  await card.getByRole('button', { name: /護照/ }).click()
  const task = taskRow(page, taskId)
  const teacherEvidence = []
  for (const [, status] of decisions) {
    await task.getByLabel('改狀態').selectOption(status)
    teacherEvidence.push(await exchange(() => button(task, '儲存狀態').click(), teacherTarget, status))
    await expect(task.locator('.ppt-passport-checkin__feedback')).toContainText(/已存好|沖回/)
  }
  expect(studentEvidence).toEqual(teacherEvidence)
  expect(studentEvidence.map(item => item.rev)).toEqual([2, 3, 4, 5])
  expect(studentEvidence.some(item => item.added.length)).toBe(true)
  expect(studentEvidence.some(item => item.reversed.length)).toBe(true)
  expect(studentEvidence.flatMap(item => item.added.map(([event]) => event))).toContain('daily_quest.complete')
})
