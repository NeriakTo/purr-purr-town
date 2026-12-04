import { loadExcel } from '../export/load-excel.js'
import { downloadBuffer, downloadSpreadsheet } from '../export/spreadsheet.js'
import { assessmentFieldOrder, behaviorGroups, recordFields } from './comment-assessment-fields.js'
import { exportCommentRows } from './comment-model.js'

const columns = [
  { title: '座號', width: 10 }, { title: '姓名', width: 16 }, { title: '觀察紀錄', width: 50 },
  { title: '評語', width: 60 }, { title: '八字箴言', width: 22 },
]

export function exportComments({ classroomName, semester, students, downloadHost }) {
  return downloadSpreadsheet({
    filename: classroomName + '_' + semester + '_評語.xlsx',
    sheetName: '學期評語',
    title: classroomName + '　' + semester + '　學期評語',
    columns,
    rows: exportCommentRows(students),
    downloadHost,
  })
}

const schoolHeaders = [
  [
    '※年級', '※班級編號', '※座號', '※姓名',
    ...behaviorGroups.flatMap(({ label, items }) => ['※' + label, ...items.map(() => '')]),
    '團體活動紀錄', '公共服務紀錄', '', '校內外特殊表現紀錄', '', '學期成績單導師評語', '學籍卡導師評語',
  ],
  [
    '', '', '', '',
    ...behaviorGroups.flatMap(({ items }) => [...items.map(({ label }) => label), '具體建議']),
    '', ...recordFields.slice(1).map(({ label }) => label), '', '',
  ],
]

const schoolMerges = [
  'A1:A2', 'B1:B2', 'C1:C2', 'D1:D2', 'E1:J1', 'K1:P1', 'Q1:V1', 'W1:AB1', 'AC1:AH1',
  'AI1:AI2', 'AJ1:AK1', 'AL1:AM1', 'AN1:AN2', 'AO1:AO2',
]

function schoolText(value) {
  const text = String(value ?? '')
  return /^[=+\-@]/.test(text) ? "'" + text : text
}

export async function exportSchoolComments({ schoolClass: { grade, classNum }, students, downloadHost }) {
  const { Workbook } = await loadExcel()
  const workbook = new Workbook()
  const sheet = workbook.addWorksheet('日常表現與導師評語')
  sheet.addRows(schoolHeaders)
  schoolMerges.forEach(range => sheet.mergeCells(range))
  for (const { seat, name, assessment, confirmed } of students) {
    const row = [grade, classNum, seat, name, ...assessmentFieldOrder.map(key => assessment.confirmed[key]),
      confirmed.comment, confirmed.motto]
    sheet.addRow(row.map((value, index) => index === 2 ? Number.parseInt(value, 10) || 0 : schoolText(value)))
  }
  const filename = `日常行為表現與導師評語匯入檔(${grade}0${classNum}).xlsx`
  downloadBuffer(await workbook.xlsx.writeBuffer(), filename, downloadHost)
}
