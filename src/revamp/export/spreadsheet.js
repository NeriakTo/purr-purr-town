const fill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
const center = { horizontal: 'center', vertical: 'middle' }

// columns 接 { title, width }，rows 每列接對應欄位的陣列。
// rowStyle 可依列序回傳 { fillColor, bold }。儲存格維持值的型別，字串會寫成文字。
// downloadHost 是啟動匯出的畫面容器；視窗開啟時，下載連結須在該視窗內才能操作。
export async function downloadSpreadsheet({ filename, sheetName, title, columns, rows, rowStyle, downloadHost }) {
  const { Workbook } = await import('exceljs')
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

  const buffer = await workbook.xlsx.writeBuffer()
  if (!downloadHost.isConnected) return
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  downloadHost.append(link)
  link.click()
  link.remove()
  // 下載由瀏覽器非同步接手，立即撤銷可能先於下載讀取。
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
