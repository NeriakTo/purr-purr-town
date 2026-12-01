import process from 'node:process'
import { expect, test } from '@playwright/test'
import { button, enter, openCard, taskRow } from './passport-fixture.js'

test.use({ timezoneId: 'Asia/Taipei' })

test('護照歷史補登轉接舊資料提問，取消保留原狀態', async ({ page }) => {
  const origin = new URL('http://127.0.0.1:' + process.env.PPT_E2E_WEB_PORT)
  expect(origin.hostname).toBe('127.0.0.1')
  await enter(page)
  await openCard(page)
  const target = button(taskRow(page, 'legacy'), '準時')
  await expect(target).toBeEnabled()
  await target.click()
  const question = page.getByRole('alertdialog', { name: '這是舊版留下的紀錄' })
  await expect(question).toBeVisible()
  await button(question, '取消').click()
  await expect(target).toBeFocused()
})
