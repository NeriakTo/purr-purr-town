import { splitSubmitBatches } from '../net/batches.js'
import { definitions as assessmentDefinitions, saveAssessmentType } from '../ops/comment-assessment.definitions.js'
import { definitions as commentDefinitions, validCommentSemester } from '../ops/comment.definitions.js'
import { InvalidOperationInput } from '../ops/validation.js'
import { confirmedSchoolCommentClass, settingsSnapshot } from '../settings/settings-data.js'
import { rosterOf } from '../task-overview/task-overview-model.js'
import { assessmentFieldOrder, behaviorGroups, recordFields } from './comment-assessment-fields.js'
import { buildComments, hasCommentText } from './comment-model.js'

const saveCommentType = 'comment.save'
const prepareAssessment = assessmentDefinitions[0].prepare
const prepareComment = commentDefinitions.find(({ type }) => type === saveCommentType).prepare
const textFields = ['comment', 'motto']
const textLabels = { comment: '評語', motto: '八字箴言' }
const ratingKeys = behaviorGroups.flatMap(({ items }) => items.map(({ key }) => key))
const suggestionKeys = behaviorGroups.map(({ suggestionKey }) => suggestionKey)
const recordKeys = recordFields.map(({ key }) => key)
const probeId = '00000000-0000-4000-8000-000000000000'
const notSynced = '資料尚未同步，請連線後再試'
const unknownVersion = '資料版本未確認'
const invalidContent = '這列有無法寫入的內容'

function integer(value) {
  const text = typeof value === 'string' ? value.trim() : value
  const number = typeof text === 'string' && /^\d+$/.test(text) ? Number(text) : text
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

function matchesText(value, baseline) {
  const text = String(baseline ?? '')
  return value === text || (/^[=+\-@]/.test(text) && value === "'" + text)
}

function collectBySeat(rows, seatOf) {
  const index = new Map()
  for (const row of rows) {
    const seat = integer(seatOf(row))
    if (seat === null) continue
    const entries = index.get(seat) ?? []
    entries.push(row)
    index.set(seat, entries)
  }
  return index
}

export function importReadiness(data) {
  if (!data) return notSynced
  if (data.writeReason) return data.writeReason
  if (data.state.notCreated || data.queued.some(operation => operation.type === 'class.create')) {
    return '這個班沒有建成，不能再記'
  }
  const roster = rosterOf(data.rows)
  const classTerm = data.confirmed.find(row => row.entity === 'setting' && row.key.key === 'currentSemester')
  const incompleteRoster = data.rows.some(row => row.entity === 'student' && row.incomplete &&
    (!row.value || row.value.enrollment_status === 'enrolled'))
  if (!hasCommentText(data.classroomName) || incompleteRoster || roster.some(person => !hasCommentText(person.name))) {
    return notSynced
  }
  if (!data.knownMissing && (!roster.length || !classTerm || classTerm.incomplete)) return notSynced
  if (!roster.length) return '尚無學生資料'
  return ''
}

function readFields(keys, values) {
  return Object.fromEntries(keys.flatMap((key, index) => values[index] ? [[key, values[index]]] : []))
}

function groupLabel(keys, fields, label, unit) {
  const count = keys.filter(key => Object.hasOwn(fields, key)).length
  return count ? label + ' ' + count + ' ' + unit : null
}

function summarize(assessment, text, locked) {
  const changes = [
    groupLabel(ratingKeys, assessment, '行為', '項'), groupLabel(suggestionKeys, assessment, '具體建議', '格'),
    groupLabel(recordKeys, assessment, '多元表現', '格'), ...Object.keys(text).map(field => textLabels[field]),
  ].filter(Boolean)
  const notices = locked.map(field => textLabels[field] + '已鎖定，不動')
  return (changes.join('、') || '沒有要更新的內容') + (notices.length ? '（' + notices.join('、') + '）' : '')
}

function validInput(prepare, key, fields) {
  if (!Object.keys(fields).length) return true
  try {
    prepare({ ...key, ...fields, expect: { rev: 0 } })
    return true
  } catch (error) {
    if (!(error instanceof InvalidOperationInput)) throw error
    return false
  }
}

function fitsOperations(classId, key, changes) {
  const operations = changes.map(([type, expect, fields], index) => ({
    payload: { ...key, ...fields }, expect, type, v: 1, op_id: probeId, batch_id: probeId,
    client_seq: Number.MAX_SAFE_INTEGER - changes.length + 1 + index, client_time: '2000-01-01T00:00:00.000Z',
  }))
  return !splitSubmitBatches({ classId, operations }).blocked
}

function difference(person, cells, semester, classId) {
  const assessment = readFields(assessmentFieldOrder, cells.slice(4, 39))
  const text = readFields(textFields, cells.slice(39))
  const key = { student_id: person.id, semester }
  const assessmentVersion = person.assessment.expect
  const textVersion = person.confirmedRow?.incomplete ? null : person.expect
  if (!validInput(prepareAssessment, key, assessment) || !validInput(prepareComment, key, text)) {
    return { error: invalidContent }
  }

  const assessmentChanges = Object.fromEntries(Object.entries(assessment)
    .filter(([field, value]) => !matchesText(value, person.assessment.projected[field])))
  const textChanges = {}
  const locked = []
  for (const [field, value] of Object.entries(text)) {
    if (matchesText(value, person.projected[field])) continue
    if (person.projected[field + '_locked']) locked.push(field)
    else textChanges[field] = value
  }
  const changes = [
    [saveAssessmentType, assessmentVersion, assessmentChanges],
    [saveCommentType, textVersion, textChanges],
  ].filter(([, , fields]) => Object.keys(fields).length > 0)
  if (!fitsOperations(classId, key, changes)) return { error: invalidContent }
  if (changes.some(([, expect]) => !expect)) return { error: unknownVersion }
  return {
    summary: summarize(assessmentChanges, textChanges, locked),
    items: changes.map(([type, expect, fields]) => ({ type, input: { ...key, ...fields, expect } })),
    basis: [
      Object.keys(assessment).length ? [assessmentVersion, person.assessment.projected] : null,
      Object.keys(text).length
        ? [textVersion, person.projected.comment, person.projected.motto,
          person.projected.comment_locked, person.projected.motto_locked] : null,
    ],
  }
}

export function planCommentImport(fileRows, data, scope, checked = new Set()) {
  const blocked = importReadiness(data)
  const classroomName = data?.classroomName ?? ''
  const model = data && buildComments(data)
  const semester = model?.semester
  const schoolClass = data && confirmedSchoolCommentClass(settingsSnapshot(data.confirmed))
  const classMismatch = Boolean(schoolClass && fileRows.some(({ cells: [grade, classNum] }) =>
    (grade && integer(grade) !== schoolClass.grade) || (classNum && integer(classNum) !== schoolClass.classNum)))
  const rows = []
  const counts = { writable: 0, names: 0, problems: 0 }
  const items = []
  const basis = []
  if (!blocked && validCommentSemester(semester)) {
    const fileSeats = collectBySeat(fileRows, ({ cells }) => cells[2])
    const roster = collectBySeat(model.students, ({ seat }) => seat)
    for (const { line, cells, error: unreadable } of fileRows) {
      const seat = integer(cells[2])
      const candidates = roster.get(seat) ?? []
      const person = candidates.length === 1 ? candidates[0] : null
      const fileName = cells[3] ?? ''
      const base = { line, seat: cells[2] ?? '', fileName, className: person?.name ?? '', studentId: person?.id }
      const error = unreadable ||
        (seat === null && (cells[2] ? '座號格式不正確' : '缺少座號')) ||
        ((fileSeats.get(seat)?.length > 1 || candidates.length > 1) && '座號重複') ||
        (!person && '班上沒有這個座號')
      const diff = error ? { error } : difference(person, cells, semester, scope.classId)
      if (diff.error) {
        counts.problems++
        rows.push({ ...base, error: diff.error, summary: '—' })
        basis.push([base, diff.error])
        continue
      }
      const nameMismatch = !matchesText(fileName, person.name)
      if (nameMismatch) counts.names++
      const writable = diff.items.length > 0 && (!nameMismatch || checked.has(line))
      if (writable) {
        counts.writable++
        items.push(...diff.items)
      }
      rows.push({ ...base, nameMismatch, summary: diff.summary,
        status: writable ? '可寫入' : diff.items.length ? '' : '不變' })
      basis.push([base, diff.basis, diff.items])
    }
  }
  return { classroomName, semester, classMismatch, blocked, rows, counts, items,
    fingerprint: JSON.stringify([classroomName, semester, schoolClass, blocked, basis]) }
}
