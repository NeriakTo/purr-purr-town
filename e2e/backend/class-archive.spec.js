import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../../scripts/e2e/settings.js'
import { button, cardButton, password } from '../teacher-entry-fixture.js'

const settings = readE2eSettings(process.env)

test('冷選班封存與取消封存使用真版次，原班務拒收保留且點數不變', async ({ page, request }, info) => {
  const classId = randomUUID()
  const studentId = randomUUID()
  const name = '測試封存班01'
  const passcode = process.env.PPT_E2E_TEACHER_PASSWORD
  const headers = { origin: settings.webOrigin }
  const server = async (path, data) => {
    const response = await request.post(settings.apiOrigin + '/api/v2/' + path, { data, headers })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const login = await server('auth/login', { name: settings.teacherName, passcode })
  headers.authorization = 'Bearer ' + login.token
  const operation = (type, payload) => ({ op_id: randomUUID(), class_id: classId, type, payload })
  const read = () => server('read/state', { class_id: classId })
  const submit = ops => server('ops', { class_id: classId, v: 1, ops })
  const adjust = () => operation('points.adjust', { student_id: studentId, amount: 9 })
  const seed = await submit([
    operation('class.create', { class_id: classId, name, teacher_name: '測試01', alias: '', school_year: '115',
      student_count: 1, student_ids: [studentId] }),
    adjust(),
  ])
  expect(seed.receipts.map(row => row.code)).toEqual(['OK', 'OK'])
  const before = await read()
  const version = before.rows.find(row => row.entity === 'class').rev

  await page.goto('./')
  await page.getByLabel('老師名稱', { exact: true }).fill(settings.teacherName)
  await password(page).fill(passcode)
  await button(page, '登入').click()
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) })

  async function switchStatus(value, label, rev) {
    const reply = page.waitForResponse(response => response.url().endsWith('/api/v2/ops') &&
      response.request().postDataJSON()?.ops.some(op => op.type === 'class.set_status'))
    await card.getByRole('button', { name: /^更多/ }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
    const response = await reply
    const envelope = response.request().postDataJSON()
    const [sent] = envelope.ops
    const [receipt] = (await response.json()).receipts
    expect(envelope).toMatchObject({ class_id: classId })
    expect(sent).toMatchObject({ type: 'class.set_status', expect: { rev }, payload: { status: value } })
    expect(receipt).toMatchObject({ status: 'committed', code: 'OK',
      changes: [{ entity: 'class', rev: rev + 1, value: { status: value } }],
      result: { transactions: [], effects_added: [], effects_reversed: [] } })
    return { sent, receipt }
  }

  const archive = await switchStatus('archived', '封存這個班', version)
  await expect(card.getByText('已封存', { exact: true })).toBeVisible()
  const blocked = adjust()
  const [rejected] = (await submit([blocked])).receipts
  expect(rejected).toMatchObject({ op_id: blocked.op_id, status: 'rejected', code: 'CLASS_ARCHIVED', class_seq: null })

  await cardButton(page, name).click()
  await button(page.getByRole('banner'), '進入小鎮').click()
  await expect(button(page, '發布新任務')).toBeDisabled()
  await button(page.getByRole('banner'), '返回列表').click()
  const unarchive = await switchStatus('active', '取消封存', version + 1)
  await expect(card.getByText('已封存', { exact: true })).toHaveCount(0)
  await cardButton(page, name).click()
  const mapEntry = button(page.getByRole('banner'), '進入小鎮')
  if (await mapEntry.isVisible()) await mapEntry.click()
  await expect(button(page, '發布新任務')).toBeEnabled()

  const [replay] = (await submit([blocked])).receipts
  expect(replay).toMatchObject({ op_id: blocked.op_id, status: 'rejected', code: 'CLASS_ARCHIVED', replayed: true })
  const after = await read()
  expect(after.transactions.items).toEqual(before.transactions.items)
  expect(after.rows.filter(row => row.entity !== 'class')).toEqual(before.rows.filter(row => row.entity !== 'class'))
  await info.attach('封存及取消封存收據', { body: JSON.stringify({ archive, unarchive, rejected, replay }, null, 2),
    contentType: 'application/json' })
})
