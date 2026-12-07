import { expect } from '@playwright/test'
import { DEMO_ROWS, DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { actionRow, batch, diff, enterClassroomHistory, expand, member, openClassroomHistory, student } from './agent-history-classroom-fixture.js'

const id = number => student(number).id
const move = (number, before, after) => ({ ...diff('seat', before, after), student: student(number) })
export const originalObjects = { '2_0': 'obj_original' }
export const originalCustomObjects = [{ id: 'obj_original', name: '合成講桌', emoji: '📖' }]
export const seatingChanges = [
  diff('rows', 4, 3), diff('cols', 4, 3), diff('view', 'student', 'teacher'),
  move(1, '0_0', '0_1'), move(2, '0_1', '0_2'), move(3, '0_2', '1_0'),
  move(4, null, '1_1'), move(5, '3_3', null), move(6, '1_2', '2_1'),
  diff('objects', originalObjects, { '2_0': 'door' }),
  diff('custom_objects', originalCustomObjects, []),
]
export const originalSeats = {
  '0_0': id(1), '0_1': id(2), '0_2': id(3), '3_3': id(5), '1_2': id(6),
}

export async function openRestoreDestination(page, members, rows, label, title, options = {}) {
  const { sent } = await enterClassroomHistory(page, {
    ...options, rows, batches: [batch('合成還原批次', members)],
  })
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成還原批次')
  const trigger = actionRow(card, label).getByRole('button', { name: /^前往更正/ })
  const scroll = root.locator('.ppt-agent-history')
  await trigger.scrollIntoViewIfNeeded()
  const location = await scroll.evaluate(node => node.scrollTop)
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  await expect(dialog).toBeVisible()
  return { sent, root, card, trigger, scroll, location, dialog }
}

export function restoreSeating(page, { first = false, blocked = false, archived = false } = {}) {
  const roster = DEMO_ROWS.filter(row => !['student', 'announcement', 'seating'].includes(row.entity))
    .map(row => archived && row.entity === 'class'
      ? { ...row, value: { ...row.value, status: 'archived' } } : row)
  for (let number = 1; number <= 7; number++) {
    roster.push({ entity: 'student', key: { student_id: id(number) }, rev: 1,
      value: { name: student(number).name, seat_number: number, enrollment_status: 'enrolled', avatar: null } })
  }
  const value = {
    rows: 3, cols: 3, view: 'teacher',
    seats: { '0_1': id(1), '0_2': id(2), '1_0': id(3), '1_1': id(4), '1_2': id(6),
      ...(blocked && { '0_0': id(7) }) },
    objects: { '2_0': 'door' }, custom_objects: [],
  }
  const changes = first ? seatingChanges.map(({ before: omitted, ...change }) => change) : seatingChanges
  return openRestoreDestination(page, [member('seating.save', changes)], [
    ...roster, { entity: 'seating', key: { class_id: DEMO_SCOPE.classId }, rev: 1, value },
  ], '調整座位表', '座位表')
}

export const position = (dialog, key) => dialog.locator(`[data-seating-position="${key}"]`)
export const original = dialog => dialog.locator('.ppt-seating__original-seat')
export const moved = dialog => dialog.locator('.ppt-seating__current-move')
