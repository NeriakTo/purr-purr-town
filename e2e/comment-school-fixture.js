import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import ExcelJS from 'exceljs'
import { commentRow } from './comments-fixture.js'
import { DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

export const schoolClass = { grade: 4, classNum: 12 }
export const schoolSetting = value => ({ entity: 'setting', key: { key: 'schoolCommentClass' }, rev: 1, value: { value } })
export const assessmentRow = (seat, value, semester = '114-1') => ({
  entity: 'comment_assessment', rev: 1, key: { student_id: studentIdOf(seat), semester }, value,
})

const groups = [
  ['respect', '敬愛人'], ['cleanliness', '愛整潔'], ['order', '守秩序'], ['courtesy', '有禮貌'], ['environment', '做環保'],
]
const ratings = ['完全符合', '大部分符合', '部分符合', '待改進']
const records = [
  ['group_activity', 'groupActivity', '-測試團體'],
  ['school_service', 'publicServiceSchool', '@測試校內服務'],
  ['community_service', 'publicServiceCommunity', "'=測試社區服務"],
  ['school_performance', 'specialPerformanceSchool', '測試校內表現'],
  ['external_performance', 'specialPerformanceExternal', '測試校外表現\n測試第二行'],
]

const samples = [1, 2, 3, 4].map(seat => {
  const name = '測試0' + seat
  const id = ['01', '2', '3', '測試座號'][seat - 1]
  if (seat === 4) return { seat, school: { id, name } }

  const assessment = {}
  const behavior = {}
  const recordValues = {}
  for (const [groupIndex, [key, label]] of groups.entries()) {
    // 三列組合出 25 組不同的量表值，交換任何兩欄都會被比對抓到。
    const items = Array.from({ length: 5 }, (_, index) =>
      ratings[Math.floor((groupIndex * 5 + index) / 4 ** (seat - 1)) % ratings.length])
    const suggestion = (groupIndex === 0 ? '=' : '') + '測試建議' + seat + '-' + groupIndex
    behavior[label] = { items, suggestion }
    items.forEach((rating, index) => { assessment[key + '_' + (index + 1)] = rating })
    assessment[key + '_suggestion'] = suggestion
  }
  for (const [key, original, text] of records) {
    assessment[key] = text
    recordValues[original] = text
  }
  const comment = { comment: '+測試評語' + seat, motto: '測試箴言' + seat, observation: '測試觀察' + seat }
  return { seat, assessment, comment, school: { id, name, behavior, records: recordValues,
    polished_comment: comment.comment, motto: comment.motto } }
})

export function schoolRows() {
  const roster = DEMO_ROWS.filter(row => row.entity === 'student').map((row, index) => ({
    ...row,
    rev: 2,
    value: {
      ...row.value,
      seat_number: index < samples.length ? samples[index].school.id : row.value.seat_number,
      enrollment_status: index < samples.length ? 'enrolled' : 'transferred',
    },
  }))
  return [schoolSetting(schoolClass), ...roster, ...samples.slice(0, 3).flatMap(({ seat, assessment, comment }) => [
    assessmentRow(seat, assessment), commentRow(seat, comment, '114-1'),
  ]), assessmentRow(1, { group_activity: '測試其他學期團體' }, '114-2'),
  commentRow(1, { comment: '測試其他學期評語', motto: '測試其他學期箴言' })]
}

const fixture = filename => new URL('./fixtures/comment-school/' + filename, import.meta.url)
export const readHeaders = async () => JSON.parse(await readFile(fixture('headers.json'), 'utf8'))

export async function originalExport(source) {
  if (!source) return JSON.parse(await readFile(fixture('original-export.json'), 'utf8'))
  const html = await readFile(source, 'utf8')
  const snippets = [
    /const BEHAVIOR_CONFIG = [\s\S]+?(?=const BEHAVIOR_OPTIONS =)/,
    /const initializeStudentData = [\s\S]+?(?=onMounted\()/,
    /const sanitizeForExcel = [\s\S]+?(?=const copyResult =)/,
  ].map(pattern => {
    const match = html.match(pattern)
    if (!match) throw new Error('找不到正本匯出所需的程式片段')
    return match[0]
  })
  // 直接執行正本的表頭、列值、跳脫與合併邏輯，只替換依賴 CDN 的序列化介面。
  const result = {}
  runInNewContext(snippets.join('\n') + '\nexportToExcel()', {
    db: {}, currentClassData: { value: { grade: '4', classNum: '12' } },
    students: { value: structuredClone(samples.map(({ school }) => school)) },
    XLSX: {
      utils: {
        aoa_to_sheet: rows => ({ rows }),
        book_new: () => ({}),
        book_append_sheet: (book, sheet, name) => Object.assign(book, {
          name, rows: sheet.rows, merges: sheet['!merges'],
        }),
      },
      writeFile: (book, filename) => Object.assign(result, book, { filename }),
    },
  })
  // ExcelJS 接受它所在執行環境的陣列。
  return structuredClone(result)
}

export async function originalWorkbook({ name, rows, merges }) {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(name)
  sheet.addRows(rows)
  for (const { s, e } of merges) sheet.mergeCells(s.r + 1, s.c + 1, e.r + 1, e.c + 1)
  return workbook.xlsx.writeBuffer()
}
