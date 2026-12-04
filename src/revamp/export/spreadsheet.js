import { loadExcel } from './load-excel.js'

const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
const center = { horizontal: 'center', vertical: 'middle' }
const filenameLimit = 240
const invalidFilenameChars = '<>:"/\\|?*'

export function cleanSpreadsheetFilename(filename) {
  const clean = [...filename].map(character => {
    const code = character.codePointAt(0)
    return code < 32 || (code >= 127 && code <= 159) || invalidFilenameChars.includes(character) ? '_' : character
  }).join('').trim().replace(/^[. ]+|[. ]+$/g, '')
  const encoder = new TextEncoder()
  if (encoder.encode(clean).length <= filenameLimit) return clean || '匯出.xlsx'

  function fit(characters, size) {
    const result = []
    for (const character of characters) {
      const bytes = encoder.encode(character).length
      if (bytes > size) break
      size -= bytes
      result.push(character)
    }
    return result
  }

  const characters = [...clean]
  const head = fit(characters, 130)
  const end = fit(characters.slice(head.length).reverse(), filenameLimit - encoder.encode(head.join('') + '-').length)
  return head.join('') + '-' + end.reverse().join('')
}

export function downloadBuffer(buffer, filename, host) {
  if (!host.isConnected) return
  const link = document.createElement('a')
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = cleanSpreadsheetFilename(filename)
    host.append(link)
    link.click()
  } finally {
    link.remove()
    // 讓瀏覽器先接手非同步下載。
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

// columns 接 { title, width }，rows 每列接對應欄位的陣列。
// rowStyle 可依列序回傳 { fillColor, bold }。儲存格維持值的型別，字串會寫成文字。
// downloadHost 是啟動匯出的畫面容器；視窗開啟時，下載連結須在該視窗內才能操作。
export async function downloadSpreadsheet({ filename, sheetName, title, columns, rows, rowStyle, downloadHost }) {
  const { Workbook } = await loadExcel()
  const workbook = new Workbook()
  const sheet = workbook.addWorksheet(sheetName)
  sheet.columns = columns.map(({ width }) => ({ width }))
  sheet.mergeCells(1, 1, 1, columns.length)
  const titleCell = sheet.getCell(1, 1)
  titleCell.value = title
  titleCell.alignment = center
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } }
  titleCell.fill = fill('FF7BC496')
  sheet.getRow(1).height = 32
  sheet.getRow(2).height = 6
  const header = sheet.getRow(3)
  header.values = columns.map(column => column.title)
  header.height = 24
  header.eachCell(cell => {
    cell.alignment = center
    cell.font = { bold: true, size: 10, color: { argb: 'FF5D5D5D' } }
    cell.fill = fill('FFF5F5F5')
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFE8E8E8' } } }
  })
  rows.forEach((values, index) => {
    const style = rowStyle?.(index)
    const row = sheet.getRow(index + 4)
    row.values = values
    columns.forEach((_, columnIndex) => {
      const cell = row.getCell(columnIndex + 1)
      cell.alignment = center
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFF0F0F0' } } }
      if (style?.fillColor) cell.fill = fill(style.fillColor)
      if (style?.bold) cell.font = { bold: true, size: 11, color: { argb: 'FF5D5D5D' } }
    })
  })

  downloadBuffer(await workbook.xlsx.writeBuffer(), filename, downloadHost)
}
