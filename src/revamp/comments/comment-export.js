import { downloadSpreadsheet } from '../export/spreadsheet.js'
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
