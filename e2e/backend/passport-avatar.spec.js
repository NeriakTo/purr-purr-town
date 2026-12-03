import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../../scripts/e2e/settings.js'
import { button, openCard, passport, tab } from '../passport-fixture.js'
import { cardButton, origins, password, storage } from '../teacher-entry-fixture.js'

const settings = readE2eSettings(process.env)

test('真後端同村民同版只接受先送的頭像，封存兩種先後均收斂', async ({ browser, page, request }, info) => {
  expect(origins().api.hostname).toBe('127.0.0.1')
  const classId = randomUUID()
  const studentId = randomUUID()
  const className = '測試頭像班01'
  const passcode = process.env.PPT_E2E_TEACHER_PASSWORD
  const headers = { origin: settings.webOrigin }
  async function server(path, data) {
    const result = await request.post(settings.apiOrigin + '/api/v2/' + path, { data, headers })
    expect(result.status()).toBe(200)
    return result.json()
  }
  const login = await server('auth/login', { name: settings.teacherName, passcode })
  headers.authorization = 'Bearer ' + login.token
  const operation = (type, payload, expect) => ({ op_id: randomUUID(), class_id: classId, type, payload, ...(expect && { expect }) })
  const submit = async op => (await server('ops', { class_id: classId, v: 1, ops: [op] })).receipts[0]
  const read = () => server('read/state', { class_id: classId })
  const makeAvatar = (avatar, rev) => operation('student.update_profile', { student_id: studentId, avatar }, { rev })
  const status = (status, rev) => operation('class.set_status', { status }, { rev })
  expect(await submit(operation('class.create', { class_id: classId, name: className, teacher_name: '測試01',
    alias: '', school_year: '115', student_count: 1, student_ids: [studentId] }))).toMatchObject({ status: 'committed' })
  const other = await browser.newPage({ baseURL: settings.webOrigin })

  async function prepare(target, avatar) {
    await target.goto('./')
    await target.getByLabel('老師名稱', { exact: true }).fill(settings.teacherName)
    await password(target).fill(passcode)
    await button(target, '登入').click()
    await cardButton(target, className).click()
    await button(target.locator('.ppt-map-topbar'), '進入小鎮').click()
    await openCard(target)
    await tab(target, '編輯資料').click()
    await button(passport(target), '更換頭像').click()
    await passport(target).getByRole('radio', { name: avatar, exact: true }).click()
  }

  async function send(target) {
    const reply = target.waitForResponse(response => response.url().endsWith('/api/v2/ops') &&
      response.request().postDataJSON()?.ops?.some(op => op.type === 'student.update_profile'))
    await button(passport(target), '儲存變更').click()
    const response = await reply
    const [op] = response.request().postDataJSON().ops
    const [receipt] = (await response.json()).receipts
    return { op, receipt }
  }

  const release = Promise.withResolvers()
  try {
    await Promise.all([prepare(page, '貓'), prepare(other, '狗')])
    await other.route(settings.apiOrigin + '/api/v2/ops', async route => {
      await release.promise
      await route.continue()
    })
    const second = send(other)
    const first = await send(page)
    expect(first.op.expect).toEqual({ rev: 1 })
    expect(first.receipt).toMatchObject({ status: 'committed', changes: [{ rev: 2, value: { avatar: 'v2:cat' } }] })
    await expect(passport(page).getByText('頭像 · 已存好')).toBeVisible()
    release.resolve()
    const stale = await second
    expect(stale.op.expect).toEqual({ rev: 1 })
    expect(stale.receipt).toMatchObject({ status: 'rejected', code: 'STALE_STATE', current: { rev: 2, value: { avatar: 'v2:cat' } } })
    await expect(passport(other).getByText('頭像 · 沒存成，資料已更新')).toBeVisible()
    await expect.poll(async () => (await storage(other, 'confirmedRows', 'getAll')).find(row => row.entity === 'student' &&
      row.key.student_id === studentId)?.value.avatar).toBe('v2:cat')
    await button(passport(other), '重新編輯沒存成的變更').click()
    await expect(button(passport(other), '儲存變更')).toBeEnabled()
    expect((await storage(other, 'queuedOps', 'getAll'))).toEqual([])
    const before = await read()
    const classRev = before.rows.find(row => row.entity === 'class').rev
    expect(await submit(status('archived', classRev))).toMatchObject({ status: 'committed' })
    const late = makeAvatar('v2:fox', 2)
    const rejected = await submit(late)
    expect(rejected).toMatchObject({ status: 'rejected', code: 'CLASS_ARCHIVED' })
    expect((await read()).rows.find(row => row.entity === 'student').value.avatar).toBe('v2:cat')
    expect(await submit(status('active', classRev + 1))).toMatchObject({ status: 'committed' })
    expect(await submit(late)).toEqual({ ...rejected, replayed: true })
    expect((await read()).rows.find(row => row.entity === 'student').value.avatar).toBe('v2:cat')
    const newId = randomUUID()
    const add = operation('student.add', { student_id: newId, seat_number: 25, name: '測試25' })
    const assign = operation('student.update_profile', { student_id: newId, avatar: 'v2:owl' }, { after_op: add.op_id })
    const added = await submit(add)
    expect(added).toMatchObject({ status: 'committed' })
    expect(await submit(status('archived', classRev + 2))).toMatchObject({ status: 'committed' })
    const missed = await submit(assign)
    const newRows = (await read()).rows.filter(row => row.key.student_id === newId)
    expect(missed).toMatchObject({ status: 'rejected', code: 'CLASS_ARCHIVED' })
    expect(newRows).toHaveLength(2)
    expect(added.changes.every(row => row.last_op_id === add.op_id)).toBe(true)
    expect(newRows.find(row => row.entity === 'student')).toMatchObject({ rev: 1, value: { avatar: null } })
    expect(newRows.find(row => row.entity === 'account')).toMatchObject({ rev: 1, value: { balance: 0 } })
    expect(await submit(status('active', classRev + 3))).toMatchObject({ status: 'committed' })
    expect(await submit(assign)).toEqual({ ...missed, replayed: true })
    const repair = operation('student.update_profile', { student_id: newId, avatar: 'v2:owl' }, { after_op: add.op_id })
    const repaired = await submit(repair)
    expect(repaired).toMatchObject({ status: 'committed', changes: [{ rev: 2, value: { avatar: 'v2:owl' } }] })
    await info.attach('頭像版本、封存及分批收據', { body: JSON.stringify({ first, stale, rejected, added, missed, repaired }, null, 2),
      contentType: 'application/json' })
  } finally {
    release.resolve()
    await other.close()
  }
})
