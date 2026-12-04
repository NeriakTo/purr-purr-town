import { loadExcel } from '../export/load-excel.js'
import { cellContent, displayPositions } from './seating-model.js'

function seatingMatrix(value, students, objects) {
  const cells = displayPositions(value).map(key => cellContent(value, key, students, objects))
  return Array.from({ length: value.rows }, (_, row) => cells.slice(row * value.cols, (row + 1) * value.cols))
}

function documentTitle(classroomName) {
  return classroomName ? classroomName + ' 座位表' : '座位表'
}

export async function exportSeating(host, classroomName, value, students, objects) {
  const { Workbook } = await loadExcel()
  const workbook = new Workbook()
  const sheetTitle = documentTitle(classroomName.replace(/[\\/*?:[\]]/g, '_').slice(0, 27).replace(/^'+|'+$/g, ''))
  const sheet = workbook.addWorksheet(sheetTitle, { pageSetup: { paperSize: 9, orientation: 'landscape' } })
  const podium = () => {
    const row = sheet.addRow(['講台'])
    if (value.cols > 1) sheet.mergeCells(row.number, 1, row.number, value.cols)
    row.alignment = { horizontal: 'center', vertical: 'middle' }
  }
  if (value.view !== 'student') podium()
  else sheet.addRow([documentTitle(classroomName)])

  for (const cells of seatingMatrix(value, students, objects)) {
    const row = sheet.addRow(cells.map(cell => cell.text))
    row.height = 32
    row.alignment = { wrapText: true, horizontal: 'center', vertical: 'middle' }
    row.eachCell((cell, column) => {
      const objectColor = cells[column - 1].object?.color
      if (/^#[0-9a-f]{6}$/i.test(objectColor)) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + objectColor.slice(1) } }
      }
    })
  }
  if (value.view === 'student') podium()
  for (let col = 1; col <= value.cols; col++) sheet.getColumn(col).width = 20

  const data = await workbook.xlsx.writeBuffer()
  if (!host?.isConnected) return
  const url = URL.createObjectURL(new Blob([data], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }))
  const link = document.createElement('a')
  const safeName = Array.from(classroomName).slice(0, 120).join('').replace(/[<>:"/\\|?*]/g, '_').trim()
  link.download = safeName ? safeName + '_座位表.xlsx' : '座位表.xlsx'
  link.href = url
  host.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export function printSeating(classroomName, value, students, objects) {
  const popup = window.open('', '_blank', 'popup')
  if (!popup) throw new Error('無法開啟列印視窗')
  popup.opener = null
  const doc = popup.document
  const title = documentTitle(classroomName)
  doc.title = title
  doc.documentElement.lang = 'zh-Hant'
  const colors = getComputedStyle(document.documentElement)
  for (const token of ['--ppt-ex-bg', '--ppt-line', '--ppt-text-2']) {
    doc.documentElement.style.setProperty(token, colors.getPropertyValue(token))
  }
  const style = doc.createElement('style')
  style.textContent = `
    @page { size: A4 landscape; margin: 10mm; }
    body { font: 14px system-ui, sans-serif; text-align: center; }
    h1 { font-size: 20px; margin: 0 0 10px; }
    p { background: var(--ppt-ex-bg); border: 1px solid var(--ppt-line); padding: 4px; margin: 6px auto; width: 50%; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    td { border: 1px solid var(--ppt-text-2); height: 32px; padding: 2px; overflow-wrap: anywhere; }
    tr { break-inside: avoid; }
  `
  doc.head.append(style)
  const heading = doc.createElement('h1')
  heading.textContent = title
  const podium = doc.createElement('p')
  podium.textContent = '講台'
  const table = doc.createElement('table')
  const body = table.createTBody()
  for (const cells of seatingMatrix(value, students, objects)) {
    const row = body.insertRow()
    for (const { text, object } of cells) {
      const cell = row.insertCell()
      cell.textContent = text
      if (/^#[0-9a-f]{6}$/i.test(object?.color)) cell.style.backgroundColor = object.color
    }
  }
  doc.body.replaceChildren(heading, ...(value.view === 'student' ? [table, podium] : [podium, table]))
  popup.print()
}
