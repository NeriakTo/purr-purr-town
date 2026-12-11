import { parseAvatarKey } from '../avatar/catalog.js'
import { currencyOf } from '../plaza/plaza-model.js'
import { assignmentStatus, hasAssignedStatus } from '../read/task-assignments.js'
import { subjectsOf, taskName, taskTypesOf } from '../today/today-model.js'
import { correctionRoundNumber } from '../ops/correction.definitions.js'
import { overviewVersion } from '../task-overview/task-overview-model.js'

export const STATUS = {
  pending: '待收', on_time: '準時', late: '遲交', missing: '缺交',
  leave: '請假', exempt: '免交', makeup: '補交',
}
export const ENROLLMENT = { enrolled: '在校', home_study: '在家自學', transferred: '轉出', archived: '封存' }
export const EDIT_LABELS = {
  'student.update_profile': '村民姓名、座號',
  'student.set_enrollment': '在學狀態',
  'student.set_exempt_rules': '自動免交規則',
  'student.set_exempt_subjects': '不用交的科目',
}
export function editOperationLabel({ type, payload }) {
  if (type === 'student.update_profile' && 'avatar' in payload) {
    return 'name' in payload || 'seat_number' in payload ? '村民姓名、座號、頭像' : '頭像'
  }
  return EDIT_LABELS[type]
}

export const LOCKED = '這個班沒有建成，不能再記'
const DONE = new Set(['on_time', 'late', 'makeup'])
const EXCUSED = new Set(['leave', 'exempt'])
const ACTIVE = new Set(['enrolled', 'home_study'])

export function monthDay(date) {
  return date ? date.slice(5, 10).split('-').map(Number).join('/') : ''
}

export function passportAssetAmount(balance, rate) {
  if (!Number.isFinite(balance)) return null
  return balance > 0 ? Math.floor(balance / rate) : 0
}

export function passportAssetBreakdown(balance, { tier1Rate, tier2Rate }) {
  if (!Number.isFinite(balance) || balance <= 0) return []
  const remainder = balance % tier2Rate
  return [
    ['tier2', Math.floor(balance / tier2Rate)],
    ['tier1', Math.floor(remainder / tier1Rate)],
    ['base', remainder % tier1Rate],
  ].filter(([, amount]) => amount > 0)
}

export function passportModel({ rows, confirmed, effects, transactions = [], operations = [], blocked }, studentId, date, today, taskId) {
  const of = entity => rows.filter(row => row.entity === entity && row.value)
  const students = of('student').filter(row => !row.incomplete)
  const student = students.find(row => row.key.student_id === studentId)
  if (!student) return null

  const submissions = new Map(of('submission')
    .filter(row => row.key.student_id === studentId)
    .map(row => [row.key.task_id, row]))
  const restricted = new Set(effects.filter(effect => effect.status === 'legacy_unresolved' &&
    effect.student_id === studentId).map(effect => effect.task_id))
  const tasks = of('task').filter(row => !row.incomplete && row.value.voided !== true && row.value.due_on)
    .flatMap(task => {
      const { key: { task_id: id }, value } = task
      const submission = submissions.get(id)
      const status = assignmentStatus(task, studentId, submission?.value)
      if (!hasAssignedStatus(status)) return []
      const legacy = restricted.has(id)
      const submissionVersion = overviewVersion(submission, !legacy)
      const taskVersion = overviewVersion(task, false)
      return [{
        id, title: taskName(value), date: value.due_on, published: value.published_on, taskVersion, submissionVersion,
        status, restricted: legacy, blocked: Boolean(blocked?.({ id }, { id: studentId })),
        pending: Boolean(submission?.pendingOperations?.length), incomplete: submission?.incomplete === true ||
          (legacy && (!submissionVersion || !taskVersion)),
      }]
    })
  const checkinTask = tasks.find(task => task.id === taskId)
  const correctionTasks = new Map(of('task').filter(row => !row.incomplete && !row.value.voided)
    .map(row => [row.key.task_id, taskName(row.value)]))
  const corrections = of('correction').filter(row => row.value.student_id === studentId && correctionTasks.has(row.value.task_id))
    .map(row => ({
      id: row.key.correction_id, studentId, taskId: row.value.task_id, title: correctionTasks.get(row.value.task_id),
      number: correctionRoundNumber(row, rows), status: row.value.status, rev: row.rev, basisRev: row.basis_rev, incomplete: row.incomplete,
      pendingOperations: row.pendingOperations ?? [],
    }))
  if (checkinTask) {
    const submission = submissions.get(taskId)
    checkinTask.version = JSON.stringify([submission?.rev, submission?.pendingOperations?.at(-1)?.op_id])
  }
  const current = tasks.filter(task => task.date === date)
  const history = tasks.filter(task => task.date < today && task.date !== date &&
    !DONE.has(task.status)).sort((a, b) => b.date.localeCompare(a.date))
  const groupKey = student.value.group_key
  const group = groupKey ? of('group').find(row => row.key.group_key === groupKey)?.value.name || groupKey + ' 小隊' : '待分配'
  const settings = of('setting')
  const dutyJob = settings.find(row => row.key.key === 'dutyJobId')?.value.value
  const duty = of('duty').find(row => row.key.date === date)?.value.student_ids ?? []
  const jobs = of('job').filter(({ key, value }) => !value.disabled &&
    (value.assignee_ids?.includes(studentId) || (key.job_id === dutyJob && duty.includes(studentId))))
    .map(({ value }) => value.title)
  const items = confirmed.filter(row => row.entity === 'inventory_item' && row.value?.student_id === studentId && !row.incomplete)
  const uses = new Map(transactions.filter(tx => tx.kind === 'item_use').map(tx => [tx.op_id, tx]))
  const latestUse = new Map()
  for (const op of operations) {
    if (op.type !== 'inventory.use') continue
    const itemId = op.payload.item_id
    if ((latestUse.get(itemId)?.class_seq ?? -1) < op.class_seq) latestUse.set(itemId, op)
  }
  const used = items.filter(row => row.value.status === 'used').map(row => {
    const op = latestUse.get(row.key.item_id)
    const tx = uses.get(row.last_op_id ?? op?.op_id)
    return { ...row, usedAt: tx?.effective_at ?? tx?.occurred_at ?? (!row.last_op_id || row.last_op_id === op?.op_id ? op?.committed_at : undefined) }
  })
  return {
    student: student.value, students, group, jobs, current, history, used, checkinTask, corrections,
    held: items.filter(row => row.value.status === 'held'),
    balance: confirmed.find(row => row.entity === 'account' && row.key.student_id === studentId && !row.incomplete)?.value?.balance,
    currency: currencyOf(rows),
    currencyNames: settings.find(row => row.key.key === 'currency')?.value.value,
    types: taskTypesOf(rows),
    subjects: subjectsOf(rows),
    done: current.filter(task => DONE.has(task.status)).length,
    total: current.filter(task => !EXCUSED.has(task.status)).length,
  }
}

export function editFields(student) {
  return {
    name: student.name ?? '',
    seat_number: String(student.seat_number ?? ''),
    avatar: student.avatar ?? null,
    enrollment_status: student.enrollment_status,
    exempt_subjects: student.exempt_subjects ?? [],
  }
}

function sameField(left, right, key) {
  if (key === 'avatar') return JSON.stringify(left.avatar) === JSON.stringify(right.avatar)
  if (key !== 'exempt_subjects') return left[key] === right[key]
  const leftSubjects = new Set(left.exempt_subjects)
  const rightSubjects = new Set(right.exempt_subjects)
  return leftSubjects.size === rightSubjects.size && [...leftSubjects].every(subject => rightSubjects.has(subject))
}

export function changedEditFields(base, draft) {
  return Object.keys(draft).filter(key => !sameField(draft, base, key))
}

export function editPlan(studentId, base, draft, latest, students) {
  const changed = changedEditFields(base, draft)
  if (changed.some(key => !sameField(base, latest, key))) return { kind: 'changed' }
  const input = { student_id: studentId }
  const profile = {}
  const name = draft.name.trim()
  const seat = Number(draft.seat_number)
  if (changed.includes('name')) {
    if (!name) return { kind: 'invalid_name' }
    if (name !== base.name) profile.name = name
  }
  if (changed.includes('seat_number')) {
    if (!/^\d+$/.test(draft.seat_number) || seat < 1 || seat > 999) return { kind: 'invalid_seat' }
    if (String(seat) !== base.seat_number) profile.seat_number = seat
  }
  if (changed.includes('avatar')) {
    if (!parseAvatarKey(draft.avatar)) return { kind: 'invalid_input' }
    profile.avatar = draft.avatar
  }
  const targetEnrollment = changed.includes('enrollment_status') ? draft.enrollment_status : latest.enrollment_status
  const targetSeat = profile.seat_number ?? Number(latest.seat_number)
  if ((profile.seat_number !== undefined || changed.includes('enrollment_status')) && ACTIVE.has(targetEnrollment)) {
    if (!Number.isInteger(targetSeat) || targetSeat < 1 || targetSeat > 999) return { kind: 'invalid_seat' }
    if (students.some(row => row.key.student_id !== studentId &&
      row.value.seat_number === targetSeat && ACTIVE.has(row.value.enrollment_status))) return { kind: 'seat_taken' }
  }

  const items = []
  if (Object.keys(profile).length) items.push({ type: 'student.update_profile', input: { ...input, ...profile } })
  if (changed.includes('enrollment_status')) items.push({ type: 'student.set_enrollment', input: { ...input, enrollment_status: targetEnrollment } })
  if (changed.includes('exempt_subjects')) items.push({
    type: 'student.set_exempt_subjects', input: { ...input, subjects: draft.exempt_subjects },
  })
  return { kind: 'ready', items }
}

export function submissionPlan(studentId, tasks, ids, status) {
  const items = []
  for (const id of ids) {
    const task = tasks.find(row => row.id === id)
    if (!task || task.incomplete || task.blocked) return { kind: 'changed' }
    if (task.status === status) continue
    if (task.restricted && status !== 'makeup') return { kind: 'legacy_restricted' }
    items.push({ type: 'submission.set_status', input: { student_id: studentId, task_id: id, status } })
  }
  return { kind: 'ready', items }
}

export function inventoryOutcome(data, operation, event, initial) {
  if (!operation) return 'confirm'
  const id = operation.op_id
  const receipt = event?.op_id === id ? event.outcome : undefined
  const item = data?.confirmed.find(row => row.entity === 'inventory_item' && row.key.item_id === operation.payload.item_id)
  const attention = data?.attention.find(row => row.op_id === id)
  const commit = data?.operations?.some(row => row.op_id === id && row.type === 'inventory.use' && row.payload.item_id === operation.payload.item_id)
  if (receipt === 'committed' || (commit && item?.value?.status === 'used') || (item?.last_op_id === id && item.value?.status === 'used')) return 'committed'
  if (attention || ['rejected', 'programmer_error', 'cancelled'].includes(receipt)) return 'rejected'
  const pending = data?.queue.find(row => row.op_id === id)
  return initial && (!data || pending?.status === 'sending' || pending?.status === 'queued' || pending === undefined) &&
    !pending?.lastCode && (pending?.attempts ?? 0) < 2 ? 'processing' : 'confirming'
}
