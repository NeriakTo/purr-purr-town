import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../../scripts/e2e/settings.js'
import { deliveryDetails } from '../delivery-fixture.js'
import { button, cardButton, origins, password, storage } from '../teacher-entry-fixture.js'

const avatars = JSON.parse(readFileSync(new URL('../../src/revamp/avatar/avatar-catalog.json', import.meta.url), 'utf8')).avatars
const validAvatar = value => avatars.some(({ key }) => value === 'v2:' + key)

const settings = readE2eSettings(process.env)
const replyForAdd = page => page.waitForResponse(reply => reply.url().endsWith('/api/v2/ops') &&
  reply.request().postDataJSON()?.ops.some(op => op.type === 'student.add'))
const villager = (page, name) => page.locator('.ppt-plaza-card').filter({ hasText: name })

test('真後端兩份快取同座號只成立一組，另一筆拒收後補讀名冊並逐筆結案', async ({ browser, page, request }, info) => {
  expect(origins().api.origin).toBe(settings.apiOrigin)
  const classId = randomUUID()
  const className = '測試新增班01'
  const headers = { origin: settings.webOrigin }
  const passcode = process.env.PPT_E2E_TEACHER_PASSWORD
  async function server(path, data) {
    const response = await request.post(settings.apiOrigin + '/api/v2/' + path, { data, headers })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const login = await server('auth/login', { name: settings.teacherName, passcode })
  headers.authorization = 'Bearer ' + login.token
  const operation = (type, payload, expect) => ({ op_id: randomUUID(), class_id: classId, type, payload, ...(expect && { expect }) })
  const submit = ops => server('ops', { class_id: classId, v: 1, ops })
  const read = () => server('read/state', { class_id: classId })
  const [first, second, wholeTask, partTask] = Array.from({ length: 4 }, () => randomUUID())
  const today = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Asia/Taipei' }).format(new Date(login.server_time))
  const published = (task_id, title, assignee_ids) => operation('task.create', {
    task_id, title, assignee_ids, task_type: '作業', published_on: today, due_on: today,
  })
  const seeded = await submit([
    operation('class.create', { class_id: classId, name: className, teacher_name: '測試01',
      alias: '', school_year: '115', student_count: 2, student_ids: [first, second] }),
    published(wholeTask, '測試全班作業', [first, second]), published(partTask, '測試部分作業', [first]),
  ])
  expect(seeded.receipts.map(receipt => receipt.code)).toEqual(['OK', 'OK', 'OK'])
  const before = await read()
  const other = await browser.newPage({ baseURL: settings.webOrigin })

  async function openForm(tab, name) {
    await tab.goto('./')
    await tab.getByLabel('老師名稱', { exact: true }).fill(settings.teacherName)
    await password(tab).fill(passcode)
    await button(tab, '登入').click()
    await cardButton(tab, className).click()
    await button(tab.locator('.ppt-map-topbar'), '進入小鎮').click()
    await button(tab, '新增村民').click()
    const form = tab.getByRole('dialog', { name: '新增村民', exact: true })
    await form.getByLabel('村民姓名').fill(name)
    await form.getByLabel('座號').fill('26')
    return form
  }

  try {
    const forms = await Promise.all([openForm(page, '測試26'), openForm(other, '測試27')])
    const gate = Promise.withResolvers()
    let competing = 0
    for (const tab of [page, other]) {
      await tab.route(settings.apiOrigin + '/api/v2/ops', async route => {
        if (route.request().postDataJSON()?.ops?.some(op => op.type === 'student.add')) {
          if (++competing === 2) gate.resolve()
          await gate.promise
        }
        await route.continue()
      })
    }
    const replies = [replyForAdd(page), replyForAdd(other)]
    await Promise.all(forms.map(form => button(form, '新增').click()))
    const results = await Promise.all(replies.map(async promise => {
      const response = await promise
      const sentOps = response.request().postDataJSON().ops
      const receipts = (await response.json()).receipts
      expect(sentOps).toHaveLength(2)
      expect(receipts).toHaveLength(2)
      const [sent, avatar] = sentOps
      const [receipt, avatarReceipt] = receipts
      expect(avatar).toMatchObject({ type: 'student.update_profile', expect: { after_op: sent.op_id },
        payload: { student_id: sent.payload.student_id }, client_seq: sent.client_seq + 1 })
      expect(validAvatar(avatar.payload.avatar)).toBeTruthy()
      expect(avatarReceipt.op_id).toBe(avatar.op_id)
      expect(receipt.op_id).toBe(sent.op_id)
      expect(sent).not.toHaveProperty('expect')
      return { sent, receipt, avatar, avatarReceipt }
    }))
    const won = results.findIndex(({ receipt }) => receipt.status === 'committed')
    expect(won).toBeGreaterThanOrEqual(0)
    const { sent, receipt, avatar, avatarReceipt } = results[won]
    const lost = results[1 - won]
    const loser = [page, other][1 - won]
    expect(lost.receipt).toMatchObject({ status: 'rejected', code: 'INVALID_PAYLOAD' })
    expect(lost.avatarReceipt.status).toBe('rejected')
    expect(['NOT_FOUND', 'STALE_STATE']).toContain(lost.avatarReceipt.code)
    expect(avatarReceipt).toMatchObject({ status: 'committed', changes: [{
      entity: 'student', key: { student_id: sent.payload.student_id }, rev: 2,
      last_op_id: avatar.op_id, value: { avatar: avatar.payload.avatar },
    }] })
    expect(sent.payload.student_id).not.toBe(sent.op_id)
    expect(receipt.changes.map(row => row.entity).sort()).toEqual(['account', 'student'])
    for (const change of receipt.changes) expect(change).toMatchObject({
      key: { student_id: sent.payload.student_id }, last_op_id: sent.op_id,
    })
    expect(receipt.changes.find(row => row.entity === 'account').value).toMatchObject({ balance: 0, total_earned: 0 })
    expect(receipt.result).toMatchObject({ transactions: [], effects_added: [], effects_reversed: [] })
    expect((await submit([sent])).receipts).toEqual([{ ...receipt, replayed: true }])
    await expect(villager(loser, lost.sent.payload.name)).toHaveCount(0)
    await deliveryDetails(loser).click()
    const panel = loser.getByRole('dialog', { name: '連線與待送', exact: true })
    await expect(panel.getByText('座號 26 已有村民使用，' + lost.sent.payload.name + ' 沒有新增。')).toBeVisible()
    expect(await storage(loser, 'needsAttention', 'getAll')).toEqual(expect.arrayContaining([expect.objectContaining({
      operation: expect.objectContaining({ op_id: lost.sent.op_id, payload: lost.sent.payload }), receipt: lost.receipt,
    })]))
    expect(await storage(loser, 'needsAttention', 'getAll')).toEqual(expect.arrayContaining([
      expect.objectContaining({ op_id: lost.sent.op_id }),
      expect.objectContaining({ op_id: lost.avatar.op_id, receipt: lost.avatarReceipt }),
    ]))
    await expect(panel.getByRole('heading', { name: '需要處理 2 則' })).toBeVisible()
    await panel.locator('article').filter({ hasText: '沒有新增' }).getByRole('button', { name: '知道了' }).click()
    await expect(panel.getByRole('heading', { name: '需要處理 1 則' })).toBeVisible()
    expect(await storage(loser, 'needsAttention', 'getAll')).toMatchObject([{ op_id: lost.avatar.op_id }])
    await button(panel, '知道了').click()
    await expect(panel.getByText(/需要處理 1 則/)).toHaveCount(0)
    expect(await storage(loser, 'needsAttention', 'getAll')).toEqual([])
    const after = await read()
    expect(after.rows.filter(row => row.key.student_id === sent.payload.student_id).map(row => row.entity).sort())
      .toEqual(['account', 'student'])
    expect(after.rows.filter(row => row.key.student_id !== sent.payload.student_id)).toEqual(before.rows)
    expect(after.transactions.items).toEqual(before.transactions.items)
    const next = await submit([published(randomUUID(), '測試新作業', [sent.payload.student_id])])
    expect(next.receipts[0].changes).toEqual(expect.arrayContaining([expect.objectContaining({
      entity: 'submission', key: expect.objectContaining({ student_id: sent.payload.student_id }),
    })]))
    const beforeArchive = await read()
    const classRev = beforeArchive.rows.find(row => row.entity === 'class').rev
    const [archive] = (await submit([operation('class.set_status', { status: 'archived' }, { rev: classRev })])).receipts
    expect(archive).toMatchObject({ status: 'committed', code: 'OK' })
    const blocked = operation('student.add', { student_id: randomUUID(), seat_number: 28, name: '測試28' })
    const [rejected] = (await submit([blocked])).receipts
    expect(rejected).toMatchObject({ op_id: blocked.op_id, status: 'rejected', code: 'CLASS_ARCHIVED', class_seq: null })
    const archived = await read()
    expect(archived.rows.filter(row => row.entity !== 'class')).toEqual(beforeArchive.rows.filter(row => row.entity !== 'class'))
    const [restore] = (await submit([operation('class.set_status', { status: 'active' }, { rev: classRev + 1 })])).receipts
    expect(restore).toMatchObject({ status: 'committed', code: 'OK' })
    const [replay] = (await submit([blocked])).receipts
    expect(replay).toEqual({ ...rejected, replayed: true })
    const restored = await read()
    expect(restored.rows.filter(row => row.entity !== 'class')).toEqual(archived.rows.filter(row => row.entity !== 'class'))
    expect(restored.transactions.items).toEqual(archived.transactions.items)
    await info.attach('同座號成立與拒收收據', { body: JSON.stringify(results, null, 2), contentType: 'application/json' })
    await info.attach('新增與封存的兩種順序', {
      body: JSON.stringify({ archive, rejected, restore, replay }, null, 2), contentType: 'application/json',
    })
  } finally {
    await other.close()
  }
})
