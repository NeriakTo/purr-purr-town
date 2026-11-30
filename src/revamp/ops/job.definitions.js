import { InvalidOperationInput, newEntityId, requireId, requireText } from './validation.js'

export const JOB_CYCLES = Object.freeze({
  daily: '每日', weekly: '每週', monthly: '每月', semester: '每學期', once: '一次性',
})

function jobTarget({ job_id }) {
  return { entity: 'job', key: { job_id } }
}

function describeJob({ payload }) {
  const target = jobTarget(payload)
  return { expectTarget: target, targets: [target], subject: target }
}

function prepareSave({ job_id, title, salary, cycle, icon, category }, { randomUUID }) {
  requireText(title, 'title', 1, 100)
  if (!title.trim()) throw new InvalidOperationInput('title', '職稱不能空白')
  if (!Number.isInteger(salary) || salary < 0 || salary > 100000) {
    throw new InvalidOperationInput('salary', '薪資須為 0 到 100000 的整數')
  }
  if (!Object.hasOwn(JOB_CYCLES, cycle)) throw new InvalidOperationInput('cycle', '無效的發薪週期')
  if (job_id === undefined) job_id = newEntityId(randomUUID, 'job_id')
  requireId(job_id, 'job_id')
  const payload = { job_id, title, salary, cycle }
  for (const [key, value] of Object.entries({ icon, category })) {
    if (value === null || value === undefined) continue
    if (typeof value !== 'string') throw new InvalidOperationInput(key, '須為文字')
    requireText(value, key, 0, Infinity)
    payload[key] = value
  }
  return { payload, expect: 'auto' }
}

function prepareRetire({ job_id }) {
  requireId(job_id, 'job_id')
  return { payload: { job_id }, expect: 'auto' }
}

function prepareAssign({ job_id, student_ids }) {
  requireId(job_id, 'job_id')
  if (!Array.isArray(student_ids) || new Set(student_ids).size !== student_ids.length) {
    throw new InvalidOperationInput('student_ids', '指派名單須為不重複的陣列')
  }
  for (const id of student_ids) requireId(id, 'student_ids')
  return { payload: { job_id, student_ids }, expect: 'auto' }
}

function projectSave({ payload }, readValue) {
  const { title, salary, cycle, icon = null, category = null } = payload
  const target = jobTarget(payload)
  const previous = readValue(target.entity, target.key)
  return [{ ...target, value: { title, salary, cycle, icon, category, disabled: false, assignee_ids: previous?.assignee_ids ?? [] } }]
}

function projectRetire({ payload }, readValue) {
  const target = jobTarget(payload)
  if (!readValue(target.entity, target.key)) return null
  const updates = [{ ...target, value: { disabled: true } }]
  const duty = { entity: 'setting', key: { key: 'dutyJobId' } }
  if (readValue(duty.entity, duty.key)?.value === payload.job_id) updates.push({ ...duty, value: { value: null } })
  return updates
}

function projectAssign({ payload }, readValue) {
  const target = jobTarget(payload)
  const job = readValue(target.entity, target.key)
  return job && !job.disabled ? [{ ...target, value: { assignee_ids: payload.student_ids } }] : null
}

export const definitions = [
  { type: 'job.save', prepare: prepareSave, project: projectSave },
  { type: 'job.retire', prepare: prepareRetire, project: projectRetire },
  { type: 'job.set_assignees', prepare: prepareAssign, project: projectAssign },
].map(definition => ({ ...definition, describeTargets: describeJob }))
