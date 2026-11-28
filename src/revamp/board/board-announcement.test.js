import 'fake-indexeddb/auto'
import { beforeEach, expect, test } from 'vitest'
import { createOperation } from '../ops/index.js'
import { openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { runStorageTransaction } from '../storage/queue-storage.js'
import { announcementActivity, readAnnouncements } from './board-announcement.js'
import { latestBoardOperations } from './board-status.js'
import { buildBoard } from './board-model.js'

const scope = { accountId: 'teacher', classId: 'class' }
const row = (id, color, rotation, rev = 5) => ({
  entity: 'announcement', key: { announcement_id: id }, rev,
  value: { text: '兩行\n公告', color, rotation, removed: false },
})
const options = { randomUUID: () => crypto.randomUUID(), now: () => 0 }
let db

beforeEach(async () => {
  db = await openQueueDatabase({ factory: new IDBFactory() })
  await saveLocalLogin(db, scope)
})

test.each([
  ['white', 0], ['pale-blue', 1], ['apricot', 2], ['mint', 3], ['cream', 4], ['light-blue', 5],
  ['#FFF4B8', 4], ['#FFE0E0', 2], ['#dff5e1', 3], ['#E0ECFF', 1], ['#F5E1FF', 5], ['#FFECC7', 4],
  ['#FFF', 0], ['未知色', 0], ['', 0], [null, 0],
])('公告色 %s 只做顯示對照，原字串與角度保留', (rawColor, color) => {
  const { notes: [note] } = buildBoard([row('a', rawColor, 5)], '2026-11-15')
  expect(note).toMatchObject({ color, rotation: 2, rawColor, rawRotation: 5, rev: 5 })
})

test.each(['announcement.save', 'announcement.remove'])('%s 明確版本不被新確認版本替換，原自動版本仍可用', async type => {
  await runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, scope, [row('a', '', null), row('b', '', null)]))
  const input = type === 'announcement.save' ? { text: '新文字', color: '', rotation: null } : {}
  const locked = await createOperation(db, scope, type, { ...input, announcement_id: 'a', expectedRev: 2 }, options)
  const automatic = await createOperation(db, scope, type, { ...input, announcement_id: 'b' }, options)
  expect(locked.operation).toMatchObject({ expect: { rev: 2 } })
  expect(locked.operation.payload).toEqual({ ...input, announcement_id: 'a' })
  expect(automatic.operation).toMatchObject({ expect: { rev: 5 } })
  expect(await createOperation(db, scope, type, { ...input, announcement_id: 'a', expectedRev: -1 }, options))
    .toMatchObject({ kind: 'invalid_input', field: 'expectedRev' })
})

test('相同文字及其他列、其他帳班的成立紀錄不能替原公告結算', () => {
  const submitted = { ...scope, op_id: 'original', client_seq: 1, type: 'announcement.save',
    payload: { announcement_id: 'a', text: '兩行\n公告', color: null, rotation: null } }
  const local = latestBoardOperations(scope, [], [], [submitted])
  const confirmed = new Map([['a', row('a', null, null)]])
  const accepted = { ...submitted, class_seq: 5 }
  for (const op of [
    { ...accepted, op_id: 'unrelated' },
    { ...accepted, payload: { ...submitted.payload, announcement_id: 'b' } },
    { ...accepted, classId: 'other' },
    { ...accepted, accountId: 'other' },
  ]) {
    expect(announcementActivity(local, confirmed, readAnnouncements(scope, [op]).latest)).toEqual([])
  }
  expect(announcementActivity(local, confirmed, readAnnouncements(scope, [accepted]).latest))
    .toMatchObject([{ id: 'a', kind: 'saved', opId: 'original' }])
  const later = { ...accepted, op_id: 'later', class_seq: 6, client_seq: 2 }
  expect(announcementActivity(local, confirmed, readAnnouncements(scope, [later, accepted]).latest)).toEqual([])
})
