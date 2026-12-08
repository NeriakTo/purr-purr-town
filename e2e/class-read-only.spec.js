import { expect, test } from '@playwright/test'
import { DEMO_SCOPE, DAY, FIRST, SAMPLE, compact, enter, row } from './passport-fixture.js'
import { button, intercept, photo, storage } from './teacher-entry-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

test.use({ viewport: { width: 1180, height: 820 }, timezoneId: 'Asia/Taipei' })

const reasons = [
  ['未建成', { notCreated: true }, '這個班沒有建成，不能再記'],
  ['已封存', { classSummary: { status: 'archived' }, classSummaryRev: 8 }, '這個班已封存，不能再記'],
]
const select = (page, name) => page.getByRole('dialog', { name, exact: true })
const snapshot = page => Promise.all(
  ['queuedOps', 'checkInDrafts', 'queueCounters'].map(store => storage(page, store, 'getAll')),
)
const seededRows = [
  ...SAMPLE,
  row('job', { job_id: 'test-duty' }, { title: '測試值日生', salary: 1 }),
  row('setting', { key: 'dutyJobId' }, { value: 'test-duty' }),
  row('duty', { date: DAY }, { student_ids: [FIRST] }),
  row('announcement', { announcement_id: 'test-note' }, { text: '測試布告01', color: 'white', rotation: 0 }),
]

for (const [label, state, reason] of reasons) {
  test(`${label}可查閱值日與布告，原編輯的文字保留且不會送出`, async ({ page, context }) => {
    const requests = await intercept(context)
    await enter(page, { rows: seededRows })
    const duty = page.locator('.ppt-board__duty')
    await expect(button(duty, '發薪')).toBeEnabled()
    await button(page, '編輯村莊布告欄').click()
    const board = select(page, '村莊布告欄')
    const field = board.getByRole('textbox', { name: '公告內容', exact: true })
    const newNote = board.getByRole('textbox', { name: '新增公告', exact: true })
    await field.fill('測試原編輯')
    await newNote.fill('測試未儲存')
    await button(board, '顏色').click()
    const before = await snapshot(page)
    const key = [DEMO_SCOPE.accountId, DEMO_SCOPE.classId]
    const current = await storage(page, 'classState', 'get', key)
    await storage(page, 'classState', 'put', undefined, { ...current, ...state })
    await expect(button(board, '儲存')).toBeEnabled()
    await button(board, '儲存').click()
    await expect(board.getByText(reason, { exact: true })).toBeVisible()
    await expect(board.getByText('公告沒有存', { exact: true })).toHaveCount(0)
    await expect(field).toBeDisabled()
    await expect(field).toHaveValue('測試原編輯')
    await expect(newNote).toBeDisabled()
    await expect(newNote).toHaveValue('測試未儲存')
    for (const name of ['新增', '儲存', '移除', '顏色', '白']) {
      await expect(button(board, name)).toBeDisabled()
    }
    await newNote.press('Enter')
    await photo(page, `${label}-已開布告`)
    await page.keyboard.press('Escape')
    await button(compact(page), '捨棄並關閉').click()
    await expect(duty.getByRole('listitem')).toContainText('測試01')
    await expect(button(duty, '發薪')).toBeDisabled()
    await expect(button(duty, '重新設定')).toBeDisabled()
    await expect(duty.getByText(reason, { exact: true })).toBeVisible()
    await expect(page.getByText('測試布告01', { exact: true })).toBeVisible()
    await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
    expect(await snapshot(page)).toEqual(before)
    expect(requests.filter(item => item.path.endsWith('/ops'))).toEqual([])
  })

  test(`${label}仍可看小隊及座位，已開小隊編輯保留內容`, async ({ page, context }) => {
    const requests = await intercept(context)
    await enter(page)
    const original = await snapshot(page)
    await revealWorkFunctions(page)
    await button(page, '小隊管理').click()
    const squads = select(page, '小隊管理')
    await squads.getByRole('button', { name: /海風小隊|A 小隊/ }).first().click()
    const name = squads.getByRole('textbox', { name: '小隊名稱', exact: true })
    await name.fill('測試新隊名01')
    await page.evaluate(({ state, scope }) => window.__pptTest.studentMode.setClassState(state, scope), { state, scope: DEMO_SCOPE })
    await expect(name).toHaveValue('測試新隊名01')
    await expect(name).toBeDisabled()
    await expect(button(squads, '儲存變更')).toBeDisabled()
    await expect(squads.getByText(reason, { exact: true })).toBeVisible()
    await name.press('Enter')
    await photo(page, `${label}-已開小隊`)
    await page.keyboard.press('Escape')
    const discard = page.getByRole('alertdialog')
    if (await discard.isVisible()) await discard.getByRole('button', { name: /捨棄|放棄/ }).click()
    if (await squads.isVisible()) await page.keyboard.press('Escape')
    await expect(squads).toHaveCount(0)
    await revealWorkFunctions(page)
    await page.locator('[data-ppt-function="seating"]').click()
    const seats = select(page, '座位表')
    await expect(seats.getByText(reason, { exact: true })).toBeVisible()
    await expect(button(seats, '清空')).toBeDisabled()
    await expect(seats.getByLabel('行數（1 到 12）')).toBeDisabled()
    await seats.getByRole('tab', { name: '物件', exact: true }).click()
    await expect(button(seats, '新增物件')).toBeDisabled()
    await expect(button(seats, '匯出')).toBeEnabled()
    await expect(button(seats, '列印')).toBeEnabled()
    await photo(page, `${label}-座位表`)
    expect(await snapshot(page)).toEqual(original)
    expect(requests.filter(item => item.path.endsWith('/ops'))).toEqual([])
  })
}
