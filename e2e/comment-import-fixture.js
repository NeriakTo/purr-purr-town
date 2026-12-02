import { Buffer } from 'node:buffer'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import ExcelJS from 'exceljs'

export const importName = '匯入學校檔'
export const sheetName = '日常表現與導師評語'
export const importDialog = page => page.getByRole('dialog', { name: importName, exact: true })
export const sampleRow = (seat, values = {}) => ({ A: '04', B: 12, C: seat, D: '測試0' + +seat, ...values })

export async function schoolWorkbook(rows, edit = () => {}) {
  const { row0, row1, merges } = JSON.parse(await readFile(new URL('./fixtures/comment-school/headers.json', import.meta.url)))
  const book = new ExcelJS.Workbook()
  book.addWorksheet('測試說明').addRow(['測試'])
  const sheet = book.addWorksheet(sheetName)
  sheet.addRows([row0, row1])
  for (const { s, e } of merges) sheet.mergeCells(s.r + 1, s.c + 1, e.r + 1, e.c + 1)
  rows.forEach((row, index) => Object.entries(row).forEach(([column, value]) => {
    sheet.getCell(column + (index + 3)).value = value
  }))
  edit(sheet, book)
  return Buffer.from(await book.xlsx.writeBuffer())
}

export function upload(bytes, name = '測試學校檔.xlsx') {
  return { name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(bytes) }
}

export async function choose(page, button, file) {
  const choosing = page.waitForEvent('filechooser')
  await button.click()
  const chooser = await choosing
  if (file) await chooser.setFiles(file)
  return chooser.element().getAttribute('accept')
}

export async function artifact(env, name, contents) {
  const dir = process.env[env]
  if (!dir) return
  await mkdir(dir, { recursive: true })
  const file = join(dir, name)
  if (contents?.screenshot) await contents.screenshot({ path: file, animations: 'disabled' })
  else await writeFile(file, contents)
}
