import { JOB_CYCLES } from '../ops/job.definitions.js'
import { settingsJobs } from './settings-data.js'

const oldCategories = { 幹部: 'cadre', 打掃: 'cleaning', 其他: 'other' }

export async function exportConfirmedJobs(snapshot, className) {
  const { exportJobsToExcel } = await import('../../utils/exportUtils.js')
  const jobs = settingsJobs(snapshot).filter(job => !job.disabled && !snapshot.byAddress.get('job:' + job.id).incomplete)
  if (!jobs.length) return
  const assignments = Object.fromEntries(jobs.map(job => [job.id, job.assignee_ids]))
  const rows = jobs.map(job => {
    const category = oldCategories[job.category] ?? job.category
    return { ...job, cycle: JOB_CYCLES[job.cycle], category: ['cadre', 'cleaning', 'other'].includes(category) ? category : 'other' }
  })
  const students = [...snapshot.students.values()].map(student => ({ ...student, number: student.seat_number }))
  await exportJobsToExcel(rows, assignments, students, className)
}
