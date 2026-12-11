import { expect, test } from '@playwright/test'
import { FIRST, button, enter, openCard, passport, queue, student, tab } from './passport-fixture.js'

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
