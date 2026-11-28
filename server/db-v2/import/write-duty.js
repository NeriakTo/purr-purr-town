import { insertRows } from './write-schoolwork.js'

export const jobColumns = [
  'class_id', 'job_id', 'title', 'salary', 'icon', 'cycle', 'category',
  'disabled', 'assignee_ids', 'origin', 'rev', 'last_op_id',
]
export const dutyColumns = ['class_id', 'duty_date', 'student_ids', 'rev', 'last_op_id']

export async function insertDuty(client, plan) {
  const jobs = await insertRows(client, 'jobs', jobColumns, plan.jobs)
  const daily_duties = await insertRows(client, 'daily_duties', dutyColumns, plan.daily_duties)
  const setting = plan.dutyJobSetting
  if (!setting) return { jobs, daily_duties, settings_entries: 0 }

  // The recordset writer turns JSON null into SQL NULL.
  const { rowCount: settings_entries } = await client.query(`
    INSERT INTO ppt.settings_entries (class_id, key, value, rev, last_op_id)
    VALUES ($1, $2, $3::jsonb, $4, $5)
  `, [setting.class_id, setting.key, JSON.stringify(setting.value), setting.rev, setting.last_op_id])
  return { jobs, daily_duties, settings_entries }
}
