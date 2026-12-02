import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../../scripts/e2e/settings.js'
import { button, cardButton, origins, password } from '../teacher-entry-fixture.js'

const settings = readE2eSettings(process.env)

test.use({ timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 } })

test('由今日任務改期限的真收據不異動點數、每日獎勵或繳交', async ({ page, request }, info) => {
  expect(origins().api.origin).toBe(settings.apiOrigin)
  const classId = randomUUID()
  const taskId = randomUUID()
  const [missing, onTime] = [randomUUID(), randomUUID()]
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
  const next = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10)
  const operation = (type, payload, expect) => ({ op_id: randomUUID(), class_id: classId, type, payload, ...(expect && { expect }) })
  const mark = (student_id, status) => operation('submission.set_status', { task_id: taskId, student_id, status }, { rev: 1 })
  const submit = ops => server('ops', { class_id: classId, v: 1, ops })
  const seed = await submit([
    operation('class.create', { class_id: classId, name: '測試編輯班01', teacher_name: '測試01',
      alias: '', school_year: '115', student_count: 2, student_ids: [missing, onTime] }),
    operation('task.create', { task_id: taskId, title: '測試作業01', task_type: '作業', page_text: 'p.12',
      published_on: today, due_on: today, assignee_ids: [missing, onTime] }),
    mark(missing, 'missing'), mark(onTime, 'on_time'), operation('points.adjust', { student_id: onTime, amount: 9 }),
  ])
  expect(seed.receipts.map(row => row.code)).toEqual(['OK', 'OK', 'OK', 'OK', 'OK'])
  expect(seed.receipts[2].result.effects_added).toEqual([expect.objectContaining({ event: 'submission.missing' })])
  expect(seed.receipts[3].result.effects_added).toEqual([expect.objectContaining({ event: 'daily_quest.complete' })])
  expect(seed.receipts[4].result.transactions).toHaveLength(1)
  const read = () => server('read/state', { class_id: classId })
  const before = await read()

  await page.goto('./')
  await page.getByLabel('老師名稱', { exact: true }).fill(settings.teacherName)
  await password(page).fill(passcode)
  await button(page, '登入').click()
  await cardButton(page, '測試編輯班01').click()
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  const card = page.locator(`[data-ppt-task="${taskId}"]`)
  await button(card, '更多').click()
  await page.getByRole('menuitem', { name: '編輯', exact: true }).click()
  const form = page.getByRole('dialog', { name: '編輯', exact: true })
  await expect(form.getByLabel('任務名稱', { exact: true })).toHaveValue('測試作業01')
  await form.getByLabel('截止日', { exact: true }).fill(next)
  const receiptResponse = page.waitForResponse(reply => reply.url().endsWith('/api/v2/ops') &&
    reply.request().postDataJSON()?.ops.some(op => op.type === 'task.update'))
  await button(form, '儲存變更').click()
  const reply = await receiptResponse
  const [sent] = reply.request().postDataJSON().ops
  const [receipt] = (await reply.json()).receipts
  expect(sent).toMatchObject({ type: 'task.update', expect: { rev: 1 }, payload: { task_id: taskId, due_on: next } })
  expect(sent).not.toHaveProperty('base_version')
  expect(Object.keys(sent.payload).sort()).toEqual(['due_on', 'task_id'])
  expect(receipt).toMatchObject({ status: 'committed', code: 'OK', changes: [{ entity: 'task', prev_rev: 1, rev: 2 }],
    result: { transactions: [], effects_added: [], effects_reversed: [] } })
  expect((await submit([sent])).receipts).toEqual([{ ...receipt, replayed: true }])
  const after = await read()
  expect(after.rows.filter(row => row.entity !== 'task')).toEqual(before.rows.filter(row => row.entity !== 'task'))
  expect(after.transactions.items).toEqual(before.transactions.items)
  expect(after.rows.find(row => row.entity === 'task')).toMatchObject({ value: { due_on: next, published_on: today } })
  await expect(card).toHaveCount(0)
  const evidence = JSON.stringify({ sent, receipt, effectsBefore: seed.receipts.slice(2).map(row => row.result.effects_added) }, null, 2)
  await info.attach('真收據', { body: evidence, contentType: 'application/json' })
  if (process.env.PPT_EDIT_SHOTS) {
    await writeFile(join(process.env.PPT_EDIT_SHOTS, '真後端收據.json'), evidence + '\n')
    await page.screenshot({ path: join(process.env.PPT_EDIT_SHOTS, '真後端移日.png') })
  }
})
