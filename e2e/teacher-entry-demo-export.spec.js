import { test, expect } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import ExcelJS from 'exceljs'
import { schoolSetting, readHeaders } from './comment-school-fixture.js'
import { open } from './comments-fixture.js'
import { openSettings, schoolKey } from './school-comment-class-fixture.js'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { boot, button, intercept, photo, storage } from './teacher-entry-fixture.js'

test.use({ reducedMotion: 'reduce', viewport: { width: 1180, height: 844 }, timezoneId: 'Asia/Taipei' })

const sheetName = '日常表現與導師評語'
const filename = '日常行為表現與導師評語匯入檔(3012).xlsx'
const grade = root => root.getByLabel('年級', { exact: true })
const classNum = root => root.getByLabel('班序', { exact: true })

async function workPage(page) {
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await button(page.getByRole('banner'), '進入小鎮').click()
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
}

for (const [index, search] of ['?demo=1', '?demo=1&scenario=comments'].entries()) {
  test(search + ' 使用已確認的 3 年 12 班下載學校格式', async ({ page }, testInfo) => {
    const calls = await intercept(page.context())
    await boot(page, search)
    await workPage(page)
    const settings = await openSettings(page)
    await expect(grade(settings)).toHaveValue('3')
    await expect(classNum(settings)).toHaveValue('12')
    await page.keyboard.press('Escape')
    const comments = await open(page)
    const pending = page.waitForEvent('download')
    await button(comments, '匯出').click()
    const file = await pending
    expect(file.suggestedFilename()).toBe(filename)
    expect(await file.failure()).toBeNull()
    const bytes = await readFile(await file.path())
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(bytes)
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual([sheetName])
    const sheet = workbook.getWorksheet(sheetName)
    const headers = [1, 2].map(row => Array.from({ length: 6 }, (_, index) => {
      const cell = sheet.getCell(row, index + 1)
      return cell.isMerged && cell.master.address !== cell.address ? '' : cell.value
    }))
    const expected = await readHeaders()
    expect(headers).toEqual([expected.row0.slice(0, 6), expected.row1.slice(0, 6)])
    expect(sheet.model.merges).toHaveLength(14)
    expect(['A3', 'B3'].map(cell => sheet.getCell(cell).value)).toEqual(['3', '12'])
    expect(calls).toEqual([])

    const proof = {
      entrance: search, filename: file.suggestedFilename(), worksheet: sheet.name, headers, merges: sheet.model.merges.length,
    }
    await testInfo.attach('學校格式匯出證據', { body: JSON.stringify(proof), contentType: 'application/json' })
    const output = process.env.PPT_TEACHER_ENTRY_SHOTS
    if (output) {
      await writeFile(join(output, '示範匯出-' + index + '.json'), JSON.stringify(proof, null, 2) + '\n')
      await writeFile(join(output, '示範匯出-' + index + '-' + filename), bytes)
    }
    if (index === 1) await photo(page, '匯出後評語助手')
  })
}

test('一般測試入口維持空值，示範網址保留已存在的確認設定', async ({ page }) => {
  await intercept(page.context())
  await boot(page)
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await workPage(page)
  const settings = await openSettings(page)
  await expect(grade(settings)).toHaveValue('')
  await expect(classNum(settings)).toHaveValue('')
  await page.evaluate(row => window.__pptTest.board.loadConfirmed({ rows: [row] }),
    { ...schoolSetting({ grade: 4, classNum: 13 }), rev: 2 })

  await boot(page, '?demo=1')
  await workPage(page)
  const existing = await openSettings(page)
  await expect(grade(existing)).toHaveValue('4')
  await expect(classNum(existing)).toHaveValue('13')
})

test('示範網址保留本機尚待送的年級班序', async ({ page }) => {
  await intercept(page.context())
  await boot(page)
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await workPage(page)
  const settings = await openSettings(page)
  await grade(settings).fill('4')
  await classNum(settings).fill('13')
  await button(settings, '儲存設定').click()
  const queued = () => storage(page, 'queuedOps', 'getAll')
  await expect.poll(queued).toMatchObject([{ payload: { key: schoolKey, value: { grade: 4, classNum: 13 } } }])
  const drafts = await queued()
  await boot(page, '?demo=1')
  await workPage(page)
  expect(await queued()).toEqual(drafts)
  expect(await storage(page, 'confirmedRows', 'get', [
    DEMO_SCOPE.accountId, DEMO_SCOPE.classId, 'setting', JSON.stringify({ key: schoolKey }),
  ])).toBeUndefined()
})
