import { expect } from '@playwright/test'
import { DEMO_ROWS, DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { actionRow, batch, diff, enterClassroomHistory, expand, instant, member, openClassroomHistory, student } from './agent-history-classroom-fixture.js'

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

export async function openRestoreDestination(page, members, rows, label, title, { withScroll = false, ...options } = {}) {
  const earlierRows = withScroll ? Array.from({ length: 12 }, (_, index) =>
    member('class.update_info', [diff('alias', '合成舊別名', '合成別名' + index)])) : []
  const { sent } = await enterClassroomHistory(page, {
    ...options, rows, batches: [batch('合成還原批次', [...earlierRows, ...members])],
  })
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成還原批次')
  const trigger = actionRow(card, label).getByRole('button', { name: /^前往更正/ })
  const scroll = root.locator('.ppt-agent-history')
  await trigger.scrollIntoViewIfNeeded()
  const location = await scroll.evaluate(node => node.scrollTop)
  if (withScroll) expect(location).toBeGreaterThan(0)
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  await expect(dialog).toBeVisible()
  return { sent, root, card, trigger, scroll, location, dialog }
}

export function restoreSeating(page, { first = false, blocked = false, archived = false, withScroll = false } = {}) {
  const roster = DEMO_ROWS.filter(row => !['student', 'announcement', 'seating'].includes(row.entity))
    .map(row => archived && row.entity === 'class'
      ? { ...row, rev: row.rev + 1, value: { ...row.value, status: 'archived' } } : row)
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
  const changes = first ? seatingChanges.map(({ field, after, student }) => ({
    field, after, ...(student && { student }),
  })) : seatingChanges
  return openRestoreDestination(page, [member('seating.save', changes)], [
    ...roster, { entity: 'seating', key: { class_id: DEMO_SCOPE.classId }, rev: 1, value },
  ], '調整座位表', '座位表', { withScroll })
}

export const position = (dialog, key) => dialog.locator(`[data-seating-position="${key}"]`)
export const original = dialog => dialog.locator('.ppt-seating__original-seat')
export const moved = dialog => dialog.locator('.ppt-seating__current-move')

export const savedNote = {
  id: '11000000-0000-4000-8000-000000000001',
  text: '合成原公告第一行，保留換行與全部內容\n合成原公告第二行，重新貼回仍在原來的位置。',
  color: '合成任意色名',
  rotation: 12.5,
  rev: 4,
}
export const originalNoteText = '合成修改前第一行\n合成修改前第二行'
export const recovery = dialog => dialog.locator('.ppt-board-editor__restore')
export const boardRows = dialog => dialog.locator('[data-board-row]')

export function restoreAnnouncement(page, { edit = false, alreadyRestored = false, rejectAnnouncementSaves = 0,
  archived = false, color = savedNote.color, withScroll = false } = {}) {
  const notes = [
    { ...savedNote, id: '11000000-0000-4000-8000-000000000003', text: '合成先貼的公告', rev: 1 },
    { ...savedNote, color },
    { ...savedNote, id: '11000000-0000-4000-8000-000000000002', text: '合成後貼的公告', rev: 3 },
  ]
  const rows = [
    ...DEMO_ROWS.filter(row => row.entity !== 'announcement').map(row => archived && row.entity === 'class'
      ? { ...row, rev: row.rev + 1, value: { ...row.value, status: 'archived' } } : row),
    ...notes.map(({ id, rev, ...value }) => ({
      entity: 'announcement', key: { announcement_id: id }, rev,
      value: { ...value, removed: id === savedNote.id && !alreadyRestored },
    })),
  ]
  const operations = notes.map(({ id, text, color, rotation }, index) => ({
    op_id: `21000000-0000-4000-8000-00000000000${index}`, type: 'announcement.save', class_seq: index + 1,
    actor_kind: 'teacher', committed_at: instant, client_time: instant,
    payload: { announcement_id: id, text, color, rotation },
  }))
  operations.push({
    op_id: '21000000-0000-4000-8000-000000000003', type: 'announcement.remove', class_seq: 4,
    actor_kind: 'teacher', committed_at: instant, client_time: instant, payload: { announcement_id: savedNote.id },
  })
  const members = [member(edit ? 'announcement.save' : 'announcement.remove',
    [edit ? diff('text', originalNoteText, savedNote.text) : diff('removed', false, true)],
    { announcement: { id: savedNote.id, text: savedNote.text } })]
  return openRestoreDestination(page, members, rows, edit ? '改公告' : '移除公告', '村莊布告欄',
    { operations, rejectAnnouncementSaves, withScroll })
}
