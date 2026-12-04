import { loadExcel } from '../export/load-excel.js'
import { behaviorGroups, recordFields } from './comment-assessment-fields.js'

const schoolSheet = '日常表現與導師評語'
const columnCount = 41
const headers = [
  ['※年級', '※班級編號', '※座號', '※姓名',
    ...behaviorGroups.flatMap(({ label, items }) => ['※' + label, ...items.map(() => '')]),
    '團體活動紀錄', '公共服務紀錄', '', '校內外特殊表現紀錄', '', '學期成績單導師評語', '學籍卡導師評語'],
  ['', '', '', '',
    ...behaviorGroups.flatMap(({ items }) => [...items.map(({ label }) => label), '具體建議']),
    '', ...recordFields.slice(1).map(({ label }) => label), '', ''],
]
const headerMerges = new Set([
  'A1:A2', 'B1:B2', 'C1:C2', 'D1:D2', 'E1:J1', 'K1:P1', 'Q1:V1', 'W1:AB1', 'AC1:AH1',
  'AI1:AI2', 'AJ1:AK1', 'AL1:AM1', 'AN1:AN2', 'AO1:AO2',
])
const badHeader = '學校檔表頭不符，請重新選檔'
const emptyFile = '檔案沒有學生資料'
const badCell = '這列有無法讀取的儲存格'

function mergeBounds(sheet, range) {
  const [first, last = first] = range.split(':').map(address => sheet.getCell(address))
  return { top: first.row, bottom: last.row, left: first.col, right: last.col }
}

function matchesHeaders(sheet, merges, valueTypes) {
  const topMerges = merges.filter(([, { top }]) => top <= headers.length)
  if (topMerges.length !== headerMerges.size || topMerges.some(([range]) => !headerMerges.has(range))) return false
  return headers.every((values, rowIndex) => values.every((expected, columnIndex) => {
    const cell = sheet.getRow(rowIndex + 1).findCell(columnIndex + 1)
    const value = cell?.type === valueTypes.Merge ? '' : cell?.value ?? ''
    return value === expected
  }))
}

function cellText(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim() ? value : ''
  if (typeof value === 'boolean' || Number.isFinite(value)) return String(value)
  return null
}

function dataRows(sheet, merges) {
  const mergedLines = new Set()
  for (const [, { top, bottom, left }] of merges) {
    if (top < 3 || left > columnCount) continue
    for (let line = top; line <= bottom; line++) mergedLines.add(line)
  }
  const rows = new Map()
  sheet.eachRow((row, line) => {
    if (line < 3) return
    const cells = Array.from({ length: columnCount }, (_, index) => cellText(row.findCell(index + 1)?.value))
    if (cells.every(value => value === '') && !mergedLines.has(line)) return
    rows.set(line, { line, cells, ...(mergedLines.has(line) || cells.includes(null) ? { error: badCell } : {}) })
  })
  // 合併到空白列也必須讓核對者看見。
  for (const line of mergedLines) {
    if (!rows.has(line)) rows.set(line, { line, cells: [], error: badCell })
  }
  return [...rows.values()].sort((a, b) => a.line - b.line)
}

export async function inspectSchoolFile(file) {
  if (!/\.xlsx$/i.test(file.name)) return { error: '只接受 .xlsx 檔案' }
  if (!file.size) return { error: emptyFile }
  try {
    const { Workbook, ValueType } = await loadExcel()
    const workbook = new Workbook()
    await workbook.xlsx.load(await file.arrayBuffer())
    const sheet = workbook.getWorksheet(schoolSheet)
    if (!sheet) return { error: badHeader }
    const merges = sheet.model.merges.map(range => [range, mergeBounds(sheet, range)])
    if (!matchesHeaders(sheet, merges, ValueType)) return { error: badHeader }
    const rows = dataRows(sheet, merges)
    return rows.length ? { rows } : { error: emptyFile }
  } catch {
    return { error: '讀取學校檔失敗，請重新選檔' }
  }
}
