import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { readE2eSettings } from '../../scripts/e2e/settings.js'
import { button, cardButton, password } from '../teacher-entry-fixture.js'
import { revealWorkFunctions } from '../work-menu-fixture.js'

const settings = readE2eSettings(process.env)
const viewport = { width: 1920, height: 1080 }
const className = '座位表衝突測試班'
const position = (editor, row, col) => editor.locator(`[data-seating-position="${row}_${col}"]`)

async function openSeating(page) {
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="seating"]:visible').click()
  return page.getByRole('dialog', { name: '座位表', exact: true })
}

async function enterClass(page, passcode) {
  await page.goto('./')
  await page.getByLabel('老師名稱', { exact: true }).fill(settings.teacherName)
  await password(page).fill(passcode)
  await button(page, '登入').click()
  await cardButton(page, className).click()
  await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
  return openSeating(page)
}

async function move(editor, col) {
  const student = position(editor, 0, col)
  await expect(student).toHaveText(new RegExp(`^${col + 1}號 `))
  const name = await student.textContent()
  await student.click({ position: { x: 20, y: 20 } })
  await expect(student).toHaveAttribute('aria-pressed', 'true')
  await position(editor, 1, col).click()
  await expect(position(editor, 1, col)).toHaveText(name)
}

async function seatingSave(page, action) {
  const pending = page.waitForResponse(response => response.url() === settings.apiOrigin + '/api/v2/ops'
    && response.request().postDataJSON()?.ops.some(op => op.type === 'seating.save'))
  await action.click()
  const response = await pending
  const sent = response.request().postDataJSON().ops.find(op => op.type === 'seating.save')
  const receipt = (await response.json()).receipts.find(item => item.op_id === sent.op_id)
  return { sent, receipt }
}

test.use({ viewport })

test('1920×1080 座位表存檔被拒後只可放棄，保留另一台裝置的座位', async ({ browser, page, baseURL, request }) => {
  const passcode = process.env.PPT_E2E_TEACHER_PASSWORD
  const classId = randomUUID()
  const studentIds = [randomUUID(), randomUUID()]
  const classPayload = { class_id: classId, name: className, teacher_name: '測試老師',
    alias: '', school_year: '115', student_count: studentIds.length, student_ids: studentIds }
  const [firstId, secondId] = studentIds
  const initial = { rows: 6, cols: 8, view: 'teacher', seats: { '0_0': firstId, '0_1': secondId }, objects: {}, custom_objects: [] }
  const savedByB = { ...initial, seats: { '0_0': firstId, '1_1': secondId } }
  const draftA = { ...initial, seats: { '1_0': firstId, '0_1': secondId } }
  const headers = { origin: settings.webOrigin }
  const server = async (path, data) => {
    const response = await request.post(settings.apiOrigin + '/api/v2/' + path, { data, headers })
    expect(response.status()).toBe(200)
    return response.json()
  }
  const login = await server('auth/login', { name: settings.teacherName, passcode })
  headers.authorization = 'Bearer ' + login.token
  const operation = (type, payload, expect) => ({ op_id: randomUUID(), class_id: classId, type, payload, expect })
  const readSeats = async () => (await server('read/state', { class_id: classId })).rows.find(row => row.entity === 'seating')
  const submit = async op => (await server('ops', { class_id: classId, v: 1, ops: [op] })).receipts[0]
  expect(await submit(operation('class.create', classPayload))).toMatchObject({ code: 'OK' })
  const seeded = await submit(operation('seating.save', initial, { rev: (await readSeats())?.rev ?? 0 }))
  expect(seeded).toMatchObject({ code: 'OK', changes: [{ value: initial }] })
  const initialRev = seeded.changes[0].rev
  const revB = initialRev + 1
  const other = await browser.newContext({ baseURL, viewport })
  let resumeReads
  const paused = new Promise(resolve => { resumeReads = resolve })
  const readUrl = /\/api\/v2\/read\/(state|changes)$/
  try {
    const first = await enterClass(page, passcode)
    await move(first, 0)
    // 讓 A 維持開窗時的版本，兩端的存檔仍送到真後端。
    await page.route(readUrl, async route => {
      await paused
      await route.continue()
    })
    const secondPage = await other.newPage()
    const second = await enterClass(secondPage, passcode)
    await move(second, 1)
    const b = await seatingSave(secondPage, button(second, '關閉'))
    expect(b.receipt).toMatchObject({ status: 'committed', code: 'OK', changes: [{ rev: revB, value: savedByB }] })
    const afterB = await readSeats()
    expect(afterB).toMatchObject({ rev: revB, value: savedByB })

    const a = await seatingSave(page, button(first, '關閉'))
    expect(a.sent).toMatchObject({ expect: { rev: initialRev }, payload: draftA })
    expect(a.receipt).toMatchObject({ status: 'rejected', code: 'STALE_STATE', current: { rev: revB, value: savedByB } })
    resumeReads()
    await expect(first).toHaveCount(0)
    await button(page, '要處理 1').click()
    const panel = page.getByRole('dialog', { name: '連線與待送', exact: true })
    const issue = panel.getByRole('article').filter({ hasText: '座位表存檔' })
    await expect(issue).toContainText('座位表有更新，請回座位表確認')

    await expect(button(issue, '仍要改')).toHaveCount(0)
    await expect(issue.getByRole('button')).toHaveCount(1)
    const discard = button(issue, '不改了')
    await expect(discard).toBeVisible()
    await discard.click()
    await expect(issue).toHaveCount(0)
    await expect(panel.getByRole('heading', { name: '需要處理 1 則', exact: true })).toHaveCount(0)
    expect(await readSeats()).toEqual(afterB)
  } finally {
    resumeReads()
    await other.close()
  }
})
