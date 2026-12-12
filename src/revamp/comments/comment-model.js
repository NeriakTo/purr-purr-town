import { validCommentSemester } from '../ops/comment.definitions.js'
import { assessmentEntity } from '../ops/comment-assessment.definitions.js'
import { overviewVersion, rosterOf } from '../task-overview/task-overview-model.js'
import { assessmentFieldOrder, validAssessmentField } from './comment-assessment-fields.js'

export function commentVersion(row, knownMissing) {
  return overviewVersion(row, knownMissing)
}

export const hasCommentText = value => typeof value === 'string' && value.trim().length > 0
export const commentRoster = rows => rosterOf(rows).filter(person => !person.incomplete && hasCommentText(person.name))
const commentRows = rows => rows.filter(row => row.entity === 'comment' && validCommentSemester(row.key?.semester))
const indexFor = (rows, semester) => new Map(rows.filter(row => row.key.semester === semester).map(row => [row.key.student_id, row]))
const assessmentRows = rows => rows.filter(row => row.entity === assessmentEntity && validCommentSemester(row.key?.semester))

function validAssessmentRow(row) {
  const fields = row.value
  return !row.incomplete && fields !== null && typeof fields === 'object' && !Array.isArray(fields)
    && Object.entries(fields).every(([key, value]) => validAssessmentField(key, value))
}

export function assessmentVersion(confirmed, projected, knownMissing) {
  if ((confirmed && !validAssessmentRow(confirmed)) || (projected && !validAssessmentRow(projected))) return null
  return overviewVersion(projected, knownMissing)
}

function visibleAssessment(row) {
  const fields = row && validAssessmentRow(row) ? row.value : {}
  return Object.fromEntries(assessmentFieldOrder.map(key => [key, fields[key] ?? '']))
}

function currentSemester(date = new Date()) {
  const month = date.getMonth() + 1
  const schoolYear = date.getFullYear() - (month < 8 ? 1912 : 1911)
  return schoolYear + '-' + (month >= 8 || month === 1 ? 1 : 2)
}

export function buildComments({ confirmed, rows, knownMissing, semester: selected }) {
  const setting = confirmed.find(row => row.entity === 'setting' && row.key.key === 'currentSemester' && !row.incomplete)
  const preferred = setting?.value?.value
  const defaultSemester = validCommentSemester(preferred) ? preferred : currentSemester()
  const actual = commentRows(confirmed)
  const predicted = commentRows(rows)
  const savedAssessments = assessmentRows(confirmed)
  const semesters = [...new Set([defaultSemester, ...actual.map(row => row.key.semester),
    ...savedAssessments.filter(validAssessmentRow).map(row => row.key.semester)])]
    .sort((a, b) => Number(b.replace('-', '.')) - Number(a.replace('-', '.')))
  const semester = semesters.includes(selected) ? selected : defaultSemester
  const verified = indexFor(actual, semester)
  const pending = indexFor(predicted, semester)
  const verifiedAssessments = indexFor(savedAssessments, semester)
  const pendingAssessments = indexFor(assessmentRows(rows), semester)
  const avatars = new Map(rows.filter(row => row.entity === 'student').map(row => [row.key.student_id, row.value?.avatar]))
  const students = commentRoster(rows).map(person => {
    const confirmedRow = verified.get(person.id)
    const projectedRow = pending.get(person.id)
    const visible = confirmedRow?.incomplete ? {} : confirmedRow?.value ?? {}
    const projected = projectedRow?.value ?? {}
    const confirmedAssessment = verifiedAssessments.get(person.id)
    const projectedAssessment = pendingAssessments.get(person.id)
    return {
      ...person, avatar: avatars.get(person.id), confirmed: visible, projected, confirmedRow, projectedRow,
      expect: commentVersion(projectedRow, knownMissing),
      assessment: {
        confirmed: visibleAssessment(confirmedAssessment), projected: visibleAssessment(projectedAssessment),
        expect: assessmentVersion(confirmedAssessment, projectedAssessment, knownMissing),
      },
      completed: hasCommentText(visible.comment) && hasCommentText(visible.motto),
    }
  })
  return { semester, semesters, students, completed: students.filter(person => person.completed).length,
    noted: students.filter(person => hasCommentText(person.projected.observation)).length,
    locked: students.filter(({ projected }) => projected.comment_locked || projected.motto_locked).length }
}

export function exportCommentRows(students) {
  return students.map(({ seat, name, confirmed }) =>
    [seat ?? '', name, confirmed.observation ?? '', confirmed.comment ?? '', confirmed.motto ?? ''])
}

export const fieldLabels = Object.freeze({ observation: '觀察紀錄', motto: '八字箴言', comment: '評語' })
export const commentFields = Object.freeze(Object.keys(fieldLabels))

export const staleComment = '這一欄已有更新，你的修改沒有存'
export const lockedComment = '這一欄已鎖定，沒有存'
export const rejectedComment = '這筆修改沒有存'
export const conflictMessage = code => code === 'STALE_STATE' ? staleComment : code === 'COMMENT_LOCKED' ? lockedComment : rejectedComment
