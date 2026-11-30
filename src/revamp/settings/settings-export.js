import { JOB_CATEGORIES } from '../../utils/constants.js'
import { downloadSpreadsheet } from '../export/spreadsheet.js'
import { JOB_CYCLES } from '../ops/job.definitions.js'
import { jobAddress, settingsJobs } from './settings-data.js'

const oldCategories = { 幹部: 'cadre', 打掃: 'cleaning', 其他: 'other' }
const columns = [
  { title: '職務名稱', width: 24 }, { title: '圖示', width: 6 }, { title: '分類', width: 10 },
  { title: '薪資', width: 8 }, { title: '週期', width: 10 }, { title: '指派學生', width: 40 },
]

export function exportConfirmedJobs(snapshot, className, downloadHost) {
  const jobs = settingsJobs(snapshot).filter(job => !job.disabled && !snapshot.byAddress.get(jobAddress(job.id)).incomplete)
  if (!jobs.length || !downloadHost?.isConnected) return
  const rows = jobs.map(job => {
    const category = oldCategories[job.category] ?? job.category
    const label = Object.hasOwn(JOB_CATEGORIES, category) ? JOB_CATEGORIES[category].label : JOB_CATEGORIES.other.label
    const names = job.assignee_ids.map(id => snapshot.students.get(id)).filter(Boolean)
      .map(({ seat_number, name }) => seat_number == null ? name : `${seat_number}號 ${name}`)
    return [job.title, job.icon, label, job.salary, JOB_CYCLES[job.cycle], names.join('、') || '(無)']
  })
  const title = `${className}_職務表`
  return downloadSpreadsheet({ filename: title + '.xlsx', sheetName: '職務設定', title, columns, rows, downloadHost })
}
