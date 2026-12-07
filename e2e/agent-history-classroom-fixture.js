import process from 'node:process'
import { expect } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { createPinVerifier } from '../src/revamp/pin/pin-data.js'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const { apiOrigin } = readE2eSettings(process.env)
export const instant = '2026-12-08T08:00:00+08:00'
export const previousDay = '2026-12-07T16:00:00+08:00'
export const student = seat => ({ id: studentIdOf(seat), seat, name: '測試' + String(seat).padStart(2, '0') })
export const group = { key: 'A', name: '合成小隊' }
export const secondGroup = { key: 'B', name: null }
export const announcement = { id: '01000000-0000-4000-8000-000000000001', text: '合成公告修改後的完整第一行需要截斷\n合成公告修改後第二行' }
export const removed = { id: '01000000-0000-4000-8000-000000000002', text: '合成移除公告第一行\n合成移除公告第二行' }
export const originalAnnouncement = '合成公告修改前的完整第一行需要截斷\n合成公告修改前第二行'
export const privateRule = { keyword: '合成私密關鍵字', taskType: '合成私密類型' }
export const diff = (field, before, after) => ({ field, before, after })
export const added = (field, after) => ({ field, after })
export const member = (type, changes, references = {}) => ({
  type, changes, student: null, is_new: true, committed: true, result: 'correctable', can_undo: false, point_changes: [],
  ...references,
})
export const cases = [
  member('class.update_info', [diff('alias', '合成原別名', ''), diff('teacher_name', '合成原村長', ''),
    diff('school_year', '114', '115'), diff('name', '測試班', '測試班'), diff('class_id', null, announcement.id)]),
  member('class.set_status', [diff('status', 'active', 'archived')], { status: 'archived' }),
  member('class.set_status', [diff('status', 'archived', 'active')], { status: 'active' }),
  member('student.add', [added('name', '測試05'), added('seat_number', 5), added('group_key', group.key)], { student: student(5) }),
  member('student.update_profile', [diff('name', '測試04', '測試05'), diff('seat_number', 8, 5), diff('avatar', 'v2:unknown', null)],
    { student: student(5) }),
  member('student.set_enrollment', [diff('enrollment_status', 'enrolled', 'archived')], { student: student(5) }),
  member('student.set_exempt_rules', [diff('exempt_rules', [privateRule], [])], { student: student(5) }),
  member('group.assign_students', [
    { ...diff('group', group, null), student: student(1) },
    { ...diff('group', null, secondGroup), student: student(2) },
  ], { students: [student(1), student(2)] }),
  member('group.save', [added('name', group.name), added('leader', student(2))], { group }),
  member('group.save', [diff('name', '合成小隊舊名', group.name), diff('leader', student(2), null)], { group }),
  member('announcement.save', [added('text', announcement.text), added('color', 'white')], { announcement }),
  member('announcement.save', [diff('text', originalAnnouncement, announcement.text), diff('color', 'pale-blue', 'mint'),
    diff('rotation', -1, 1), diff('removed', true, false)], { announcement }),
  member('announcement.remove', [diff('removed', false, true)], { announcement: removed }),
  member('seating.save', [{ ...diff('seat', '1_1', '1_2'), student: student(1) },
    diff('objects', {}, { '1_2': 'obj_example' })], { students: [student(1)] }),
]

export function batch(batchId, members, date = previousDay) {
  return {
    batch_id: batchId, created_at: date, effective_at: date, op_count: members.length,
    pending_held: false, undone: false, members: members.map((record, index) => ({ ...record, op_id: batchId + index })), seats: [],
  }
}

export const history = page => page.getByRole('dialog', { name: '村莊歷史', exact: true })
export const button = (root, name) => root.getByRole('button', { name, exact: true })
export const agentRows = card => card.locator('[data-agent-result]')
export const actionRow = (card, label) => agentRows(card).filter({
  has: card.page().getByText(label, { exact: true }),
})
export const details = row => row.locator('xpath=following-sibling::tr[1][contains(@class, "ppt-agent-history__values")]')
export async function expand(root, id) {
  const card = root.locator('[data-agent-batch="' + id + '"]')
  await card.getByRole('button', { name: /^展開/ }).click()
  return card
}

export async function enterClassroomHistory(page, { batches = [batch('合成課堂批次', cases)], section = 'work',
  rows: providedRows, pin = false, operations = [], rejectAnnouncementSaves = 0 } = {}) {
  let seq = Math.max(1, ...operations.map(op => op.class_seq))
  let rows = providedRows ?? [
    ...DEMO_ROWS.filter(row => row.entity !== 'group' || row.key.group_key !== group.key).map(row =>
      row.entity === 'student' && row.key.student_id === student(5).id ?
        { ...row, rev: row.rev + 1, value: { ...row.value, enrollment_status: 'archived', avatar: null } } : row),
    { entity: 'group', key: { group_key: group.key }, rev: 2, value: { name: group.name, leader_student_id: null } },
    ...[announcement, removed].map(note => ({
      entity: 'announcement', key: { announcement_id: note.id }, rev: 2,
      value: { text: note.text, color: 'mint', rotation: 1, removed: note === removed },
    })),
    { entity: 'seating', key: { class_id: DEMO_SCOPE.classId }, rev: 1, value: {
      rows: 2, cols: 2, view: 'teacher', seats: { '1_2': student(1).id }, objects: {}, custom_objects: [],
    } },
  ]
  const sent = []
  await page.clock.setFixedTime(new Date(instant))
  await page.route(apiOrigin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json: { server_time: instant, ...json } })
    if (path.endsWith('/read/classes')) return reply({ classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      return reply({
        class_id: body.class_id, class_seq: seq, rows, payroll: [], legacy_effects: [],
        agent_batches: body.class_id === DEMO_SCOPE.classId ? batches : [],
        ...(path.endsWith('/state')
          ? { operations: { items: operations, next: null }, transactions: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq,
            operations: operations.filter(op => op.class_seq > body.since_seq), transactions: [] }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    const receipts = body.ops.map(op => {
      sent.push(op)
      if (op.type === 'announcement.save' && rejectAnnouncementSaves > 0) {
        rejectAnnouncementSaves--
        return { op_id: op.op_id, status: 'rejected', code: 'STALE_STATE', changes: [], class_seq: null,
          replayed: false, committed_at: null, warnings: [],
          result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
      }
      if (op.type === 'batch.undo') {
        batches = batches.map(entry => entry.batch_id !== op.payload.batch_id ? entry : {
          ...entry, undone: true, members: entry.members.map(record => record.can_undo ?
            { ...record, result: 'undone', can_undo: false } : record),
        })
      }
      const target = {
        'class.update_info': ['class', 'class_id'],
        'student.update_profile': ['student', 'student_id'],
        'student.set_enrollment': ['student', 'student_id'],
        'student.set_exempt_rules': ['student', 'student_id'],
        'group.save': ['group', 'group_key'],
        'announcement.save': ['announcement', 'announcement_id'],
        'seating.save': ['seating', 'class_id'],
      }[op.type]
      const changes = []
      if (target) {
        const [entity, key] = target
        const index = rows.findIndex(row => row.entity === entity && row.key[key] === (op.payload[key] ?? DEMO_SCOPE.classId))
        if (index >= 0) {
          const prior = rows[index]
          const next = { ...prior, rev: prior.rev + 1, prev_rev: prior.rev, prev_value: prior.value,
            last_op_id: op.op_id, value: { ...prior.value, ...op.payload,
              ...(op.type === 'announcement.save' && { removed: false }) } }
          rows = rows.with(index, next)
          changes.push(next)
        }
      }
      return { op_id: op.op_id, status: 'committed', code: 'OK', changes, class_seq: ++seq,
        replayed: false, committed_at: instant, warnings: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
    })
    return reply({ class_seq: seq, receipts })
  })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await page.evaluate(async section => {
    const { demoClass, board, shell } = window.__pptTest
    await demoClass.enter()
    await board.loadConfirmed({ rows: [], token: 'a'.repeat(64) })
    shell.navigate(section)
  }, section)
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  if (pin) await page.evaluate(async ({ accountId, verifier }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('ppt-revamp')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('accountSettings', 'readwrite')
        tx.objectStore('accountSettings').put({ status: 'set', ...verifier }, [accountId, 'teacherPin'])
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }, { accountId: DEMO_SCOPE.accountId, verifier: await createPinVerifier('2468') })
  return { sent }
}

export async function openClassroomHistory(page, section = 'work') {
  if (section === 'work') await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="history"]:visible').click()
  const root = history(page)
  await root.getByRole('combobox', { name: '日期' }).selectOption('2026-12-07')
  return root
}

export const pickedClass = page => page.getByRole('article').filter({
  has: page.getByRole('heading', { name: '測試班01', exact: true }),
})
export async function enterPickedClass(page) {
  await button(pickedClass(page), '進入村莊').click()
  await button(page.getByRole('banner'), '進入小鎮').click()
}
export async function enterClassroomPicker(page, status = 'active') {
  const classId = 'test-class-01'
  const currentTime = new Date(instant)
  let seq = 2
  let value = { name: '測試班01', alias: '', teacher_name: '測試01', school_year: '115', status }
  const history = batch('合成選班批次', [
    cases[1], cases[2], member('class.update_info', [diff('school_year', '114', '115')]),
  ])
  const sent = []
  await page.clock.setFixedTime(currentTime)
  await page.route(apiOrigin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json: { server_time: currentTime.toISOString(), ...json } })
    if (path.endsWith('/auth/login') || path.endsWith('/auth/session')) {
      return reply({ teacher: { id: 'test-account-01', name: '測試01' }, token: 'a'.repeat(64),
        device_marker: 'd'.repeat(64), pin: { status: 'unset' }, expires_at: '2026-12-09T08:00:00+08:00' })
    }
    if (path.endsWith('/read/classes')) {
      return reply({ classes: [{ class_id: classId, class_seq: seq, rev: seq, value, last_export_at: null }] })
    }
    const key = { class_id: classId }
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      return reply({ class_id: classId, class_seq: seq, rows: [{ entity: 'class', rev: seq, key, value }],
        legacy_effects: [], payroll: [], agent_batches: [history],
        ...(path.endsWith('/state') ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    const receipts = body.ops.map(op => {
      sent.push(op)
      const before = value
      value = Object.fromEntries(Object.keys(value).map(field => [field, op.payload[field] ?? value[field]]))
      const previous = seq++
      return { op_id: op.op_id, status: 'committed', code: 'OK', class_seq: seq, committed_at: currentTime.toISOString(),
        replayed: false, warnings: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        changes: [{ entity: 'class', key, prev_rev: previous, rev: seq, prev_value: before, value, last_op_id: op.op_id }],
      }
    })
    return reply({ class_seq: seq, receipts })
  })
  await page.goto('./')
  await page.getByLabel('老師名稱', { exact: true }).fill('測試01')
  await page.getByLabel('密碼', { exact: true }).fill('測試01')
  await button(page, '登入').click()
  await expect(pickedClass(page)).toBeVisible()
  return { sent }
}
