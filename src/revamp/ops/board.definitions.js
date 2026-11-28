import { resolveExpectInTransaction } from '../storage/queue-storage.js'
import { InvalidOperationInput, newEntityId, requireId, requireText } from './validation.js'

function requireDate(date) {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000-')) {
    const day = new Date(date + 'T00:00:00.000Z')
    if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date) return
  }
  throw new InvalidOperationInput('date', '日期須為有效的 YYYY-MM-DD')
}

const dutyTarget = ({ date }) => ({ entity: 'duty', key: { date } })
const announcementTarget = ({ announcement_id }) => ({ entity: 'announcement', key: { announcement_id } })

function versionedTargets(target) {
  return { expectTarget: target, targets: [target], subject: target }
}

function prepareDutySet({ date, student_ids }) {
  requireDate(date)
  if (!Array.isArray(student_ids)) {
    throw new InvalidOperationInput('student_ids', '學生名單須為陣列')
  }
  for (const id of student_ids) requireId(id, 'student_ids')
  if (new Set(student_ids).size !== student_ids.length) {
    throw new InvalidOperationInput('student_ids', '值日生編號不得重複')
  }
  return { payload: { date, student_ids }, expect: 'auto' }
}

function projectDutySet({ payload }) {
  return [{ ...dutyTarget(payload), value: { student_ids: payload.student_ids } }]
}

function prepareDutyPay({ date, include_legacy_periods }) {
  requireDate(date)
  if (include_legacy_periods !== undefined && typeof include_legacy_periods !== 'boolean') {
    throw new InvalidOperationInput('include_legacy_periods', '是否包含舊期別須為布林值')
  }
  const payload = { date }
  if (include_legacy_periods === true) payload.include_legacy_periods = true
  return { payload }
}

async function checkDutyPay(tx, scope, payload) {
  // 名單若被拒，直接發薪會使用伺服器原有的名單。
  const expect = await resolveExpectInTransaction(tx, scope, dutyTarget(payload))
  if (Object.hasOwn(expect, 'after_op')) return { kind: 'duty_roster_pending', date: payload.date }
}

function announcementExpect(expectedRev) {
  if (expectedRev === undefined) return 'auto'
  if (!Number.isSafeInteger(expectedRev) || expectedRev < 0) {
    throw new InvalidOperationInput('expectedRev', '確認版本須為非負整數')
  }
  return { rev: expectedRev }
}

function prepareAnnouncementSave({ announcement_id, text, color, rotation, expectedRev }, { randomUUID }) {
  requireText(text, 'text', 1, 500)
  if (color !== undefined && color !== null) requireText(color, 'color', 0, 30)
  if (rotation !== undefined && rotation !== null &&
      (!Number.isFinite(rotation) || Math.abs(rotation) > 360)) {
    throw new InvalidOperationInput('rotation', '角度須為負 360 到 360 的數字或 null')
  }

  if (announcement_id === undefined) announcement_id = newEntityId(randomUUID, 'announcement_id')
  else requireId(announcement_id, 'announcement_id')

  const payload = { announcement_id, text }
  if (color !== undefined) payload.color = color
  if (rotation !== undefined) payload.rotation = rotation
  return { payload, expect: announcementExpect(expectedRev) }
}

function projectAnnouncementSave({ payload }) {
  const { text, color = null, rotation = null } = payload
  return [{ ...announcementTarget(payload), value: { text, color, rotation, removed: false } }]
}

function prepareAnnouncementRemove({ announcement_id, expectedRev }) {
  requireId(announcement_id, 'announcement_id')
  return { payload: { announcement_id }, expect: announcementExpect(expectedRev) }
}

function projectAnnouncementRemove({ payload }, readValue) {
  const target = announcementTarget(payload)
  if (!readValue(target.entity, target.key)) return null
  return [{ ...target, value: { removed: true } }]
}

export const definitions = [{
  type: 'duty.set',
  prepare: prepareDutySet,
  project: projectDutySet,
  describeTargets: ({ payload }) => versionedTargets(dutyTarget(payload)),
  requiresConnection: false,
}, {
  type: 'duty.pay',
  prepare: prepareDutyPay,
  project: () => null,
  describeTargets: ({ payload }) => ({ targets: [], subject: dutyTarget(payload) }),
  requiresConnection: false,
  checkInTransaction: checkDutyPay,
}, {
  type: 'announcement.save',
  prepare: prepareAnnouncementSave,
  project: projectAnnouncementSave,
  describeTargets: ({ payload }) => versionedTargets(announcementTarget(payload)),
  requiresConnection: false,
}, {
  type: 'announcement.remove',
  prepare: prepareAnnouncementRemove,
  project: projectAnnouncementRemove,
  describeTargets: ({ payload }) => versionedTargets(announcementTarget(payload)),
  requiresConnection: false,
}]
