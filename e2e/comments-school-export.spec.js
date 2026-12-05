import { Buffer } from 'node:buffer'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import ExcelJS from 'exceljs'
import { expect, test } from '@playwright/test'
import { button, commentRow, enter, expand, inspect, open, shot } from './comments-fixture.js'
import { originalExport, originalWorkbook, readHeaders, schoolRows, schoolSetting } from './comment-school-fixture.js'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const sheetName = '日常表現與導師評語'
const filename = '日常行為表現與導師評語匯入檔(4012).xlsx'
const missingClass = '請先到村莊設定填寫年級和班序'
const captureDir = process.env.PPT_COMMENT_EXPORT_SHOTS
const comparisonDir = process.env.PPT_COMMENT_EXPORT_COMPARE

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

async function download(page, root, pendingCount = 0) {
  const event = page.waitForEvent('download', { timeout: 5000 })
  await button(root, '匯出').click()
  if (pendingCount) {
    const confirmation = page.getByRole('alertdialog', {
      name: `還有 ${pendingCount} 筆評語修改還沒送到伺服器，現在匯出的檔不會包含這些修改`, exact: true,
    })
    await expect(confirmation).toBeVisible()
    await button(confirmation, '照現在的內容匯出').click()
  }
  const file = await event
  expect(file.suggestedFilename()).toBe(filename)
  const failure = await file.failure()
  if (failure === 'canceled' && process.env.PPT_WEALTH_BLOB_PROOF === '1') {
    test.info().annotations.push({ type: 'T112-SKIP', description: 'Chromium 寫檔取消，從同一下載事件的 Blob 驗證。' })
    return Buffer.from(await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], file.url()))
  }
  expect(failure).toBeNull()
  return readFile(await file.path())
}

async function sheetFrom(bytes) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(bytes)
  expect(workbook.worksheets.map(sheet => sheet.name)).toEqual([sheetName])
  return workbook.getWorksheet(sheetName)
}

function mergeAddresses(sheet, merges) {
  return merges.map(({ s, e }) => sheet.getCell(s.r + 1, s.c + 1).address + ':' + sheet.getCell(e.r + 1, e.c + 1).address)
}

function cellAt(sheet, row, column, merges) {
  const cell = sheet.getCell(row + 1, column + 1)
  const range = merges.find(({ s, e }) => row >= s.r && row <= e.r && column >= s.c && column <= e.c)
  if (range && (row !== range.s.r || column !== range.s.c)) {
    expect(cell.type, cell.address).toBe(ExcelJS.ValueType.Merge)
    expect(cell.master.address).toBe(sheet.getCell(range.s.r + 1, range.s.c + 1).address)
    return { value: '', type: 'merged' }
  }
  return { value: cell.value, type: cell.type }
}

async function capture(page, root, name) {
  await shot(page, root, name)
  if (!captureDir) return
  await mkdir(captureDir, { recursive: true })
  await page.screenshot({ path: join(captureDir, name + '.png'), animations: 'disabled' })
}

test('學校檔逐格比對正本及獨立表頭，保留全班、座號與文字型別', async ({ page }) => {
  const original = await originalExport(process.env.PPT_COMMENT_EXPORT_REFERENCE)
  const headers = await readHeaders()
  expect({ row0: original.rows[0], row1: original.rows[1], merges: original.merges }).toEqual(headers)
  expect(original.filename).toBe(filename)
  const originalBytes = await originalWorkbook(original)
  const expected = await sheetFrom(originalBytes)
  await enter(page, { comments: schoolRows() })
  const root = await open(page)
  await root.getByRole('combobox', { name: '學期', exact: true }).selectOption('114-1')
  await expect(button(root, /測試04/)).toBeVisible()
  const actualBytes = await download(page, root)
  const actual = await sheetFrom(actualBytes)
  const merges = mergeAddresses(expected, headers.merges)
  expect(merges).toHaveLength(14)
  expect([...expected.model.merges].sort()).toEqual([...merges].sort())
  expect([...actual.model.merges].sort()).toEqual([...merges].sort())
  expect(actual.columnCount).toBe(41)
  expect(actual.rowCount).toBe(original.rows.length)
  const cells = []
  for (const [row, values] of original.rows.entries()) {
    expect(values).toHaveLength(41)
    for (const [column, value] of values.entries()) {
      const address = actual.getCell(row + 1, column + 1).address
      const left = cellAt(expected, row, column, headers.merges)
      const right = cellAt(actual, row, column, headers.merges)
      expect(left.value, '正本 ' + address).toBe(value)
      expect(right, address).toEqual(left)
      if (row < 2) expect(right.value, '獨立表頭 ' + address).toBe([headers.row0, headers.row1][row][column])
      else expect(right.type, address).toBe(column === 2 ? ExcelJS.ValueType.Number : ExcelJS.ValueType.String)
      cells.push({ address, original: left, actual: right })
    }
  }
  expect(['J3', 'AN3', 'AI3', 'AJ3', 'AK3', 'C6'].map(address => actual.getCell(address).value))
    .toEqual(["'=測試建議1-0", "'+測試評語1", "'-測試團體", "'@測試校內服務", "'=測試社區服務", 0])

  if (comparisonDir) {
    await mkdir(comparisonDir, { recursive: true })
    await Promise.all([
      writeFile(join(comparisonDir, '正本.xlsx'), originalBytes),
      writeFile(join(comparisonDir, '新版.xlsx'), actualBytes),
      writeFile(join(comparisonDir, '逐格比對.json'), JSON.stringify({
        filename, sheetName, headerCells: 82, studentCells: cells.length - 82, merges, differences: 0, cells,
      }, null, 2) + '\n'),
    ])
  }
})

test('學校匯出採所選學期的確認版，排除待送評語、評量及班級設定', async ({ page }) => {
  await enter(page, { comments: schoolRows() })
  // 評量編輯由另一施工包提供。直接在測試班的瀏覽器儲存區放一筆待送評量。
  await page.evaluate(({ scope, student_id }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('ppt-revamp')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('queuedOps', 'readwrite')
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onerror = () => { db.close(); reject(tx.error) }
      tx.objectStore('queuedOps').add({
        op_id: crypto.randomUUID(), accountId: scope.accountId, classId: scope.classId,
        client_time: new Date().toISOString(), type: 'comment_assessment.save', status: 'queued',
        expect: { rev: 1 }, payload: { student_id, semester: '114-1', group_activity: '測試待送團體' },
      })
    }
  }), { scope: DEMO_SCOPE, student_id: studentIdOf(1) })
  await page.evaluate(() => window.__pptTest.v33.queue('setting.set', { key: 'schoolCommentClass', value: { grade: 5, classNum: 13 } }))
  const root = await open(page)
  const term = root.getByRole('combobox', { name: '學期', exact: true })
  await expect(term).toHaveValue('114-2')
  const current = await sheetFrom(await download(page, root, 1))
  expect(['A3', 'B3', 'AI3', 'AN3', 'AO3'].map(address => current.getCell(address).value))
    .toEqual(['4', '12', '測試其他學期團體', '測試其他學期評語', '測試其他學期箴言'])

  await term.selectOption('114-1')
  await expand(root)
  const field = root.getByLabel('評語', { exact: true })
  await field.fill('測試待送評語')
  await field.press('Tab')
  await expect.poll(async () => (await inspect(page)).queue.map(op => op.type).sort())
    .toEqual(['comment.save', 'comment_assessment.save', 'setting.set'])
  const selected = await sheetFrom(await download(page, root, 2))
  expect(['AI3', 'AN3', 'AO3', 'D6'].map(address => selected.getCell(address).value))
    .toEqual(["'-測試團體", "'+測試評語1", '測試箴言1', '測試04'])
})

for (const [label, value] of [['年級', { grade: null, classNum: 12 }], ['班序', { grade: 4, classNum: null }]]) {
  test('缺確認' + label + '時顯示提示且不出檔', async ({ page }) => {
    await enter(page, { comments: [schoolSetting(value), commentRow(1, { comment: '測試評語' })] })
    await page.evaluate(() => window.__pptTest.v33.queue('setting.set', { key: 'schoolCommentClass', value: { grade: 4, classNum: 12 } }))
    const root = await open(page)
    await Promise.all([
      expect(page.waitForEvent('download', { timeout: 1000 })).rejects.toThrow('Timeout'),
      button(root, '匯出').click(),
      expect(root.getByRole('alert')).toHaveText(missingClass),
    ])
    if (label === '年級') await capture(page, root, '1180-缺年級')
  })
}

for (const width of [1180, 390]) {
  test(width + ' 評語工具列展開及收合五欄次要選項', async ({ page }) => {
    await enter(page, { width, comments: [commentRow(1, { comment: '測試評語' }), schoolSetting({ grade: 4, classNum: 12 })] })
    const root = await open(page)
    const more = button(root, '更多匯出選項')
    const fiveColumns = button(root, '匯出五欄評語')
    const primary = button(root, '匯出')
    await expect(primary).toBeVisible()
    await expect(root.getByRole('alert')).toHaveCount(0)
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(fiveColumns).toBeHidden()
    await more.click()
    await expect(more).toHaveAttribute('aria-expanded', 'true')
    await expect(fiveColumns).toBeVisible()
    const [primaryBox, moreBox, fiveBox] = await Promise.all([primary.boundingBox(), more.boundingBox(), fiveColumns.boundingBox()])
    expect(primaryBox.y).toBeCloseTo(moreBox.y, 0)
    expect(fiveBox.y).toBeGreaterThanOrEqual(moreBox.y + moreBox.height)
    await capture(page, root, width + '-匯出選項')
    await more.click()
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(fiveColumns).toBeHidden()
  })
}
