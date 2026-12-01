import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { applyReadRowsInTransaction } from '../data/confirmed-data.js'
import { validNewSetting } from '../ops/settings.definitions.js'
import { listOperations, openQueueDatabase, runStorageTransaction, saveLocalLogin } from '../storage/queue-storage.js'
import { confirmedSchoolCommentClass, readSettings, settingsSnapshot } from './settings-data.js'
import { changeDraft, draftOperations, writeSettings } from './settings-write.js'

const school = 'schoolCommentClass'
const blank = { grade: null, classNum: null }
const scope = { accountId: '測試教師', classId: '測試班' }
const other = { ...scope, classId: '測試乙班' }
const row = (value, rev = 1) => ({ entity: 'setting', key: { key: school }, value: { value }, rev })
const draft = (snapshot, value) => changeDraft(new Map(), school, snapshot.byAddress.get(school), () => value)

test('班級設定只接受具雙鍵的整數或空值，完整且確認後才供後續匯出', () => {
  for (const value of [blank, { grade: 1, classNum: 1 }, { grade: 6, classNum: 30 }, { grade: null, classNum: 30 }]) {
    expect(validNewSetting(school, value)).toBe(true)
  }
  for (const value of [undefined, null, [], {}, { grade: 6 }, { ...blank, extra: null }, { ...blank, grade: '1' },
    { ...blank, grade: 1.5 }, { ...blank, grade: 0 }, { ...blank, grade: 7 }, { ...blank, classNum: false },
    { ...blank, classNum: 0 }, { ...blank, classNum: 31 }]) {
    expect(validNewSetting(school, value)).toBe(false)
  }
  const complete = row({ grade: 6, classNum: 30 })
  for (const rows of [[], [row(blank)], [row({ ...blank, grade: 6 })], [row({ grade: 1 })],
    [{ ...complete, incomplete: true }], [{ ...complete, pendingOperations: [{ op_id: '測試' }] }]]) {
    expect(confirmedSchoolCommentClass(settingsSnapshot(rows))).toBeNull()
  }
  expect(settingsSnapshot([]).byAddress.get(school)).toMatchObject({ value: blank, expect: { rev: 0 } })
  expect(confirmedSchoolCommentClass(settingsSnapshot([complete]))).toEqual({ grade: 6, classNum: 30 })
})

test('空白與同值不送，設定草稿只送同鍵雙值，允許部分與清除', () => {
  const missing = settingsSnapshot([])
  const save = (snapshot, value) => draftOperations(draft(snapshot, value), scope.classId)
  expect(save(missing, { grade: '', classNum: '' }).items).toEqual([])
  expect(save(missing, { grade: '01', classNum: '' }).items).toEqual([
    { type: 'setting.set', input: { key: school, value: { grade: 1, classNum: null } } },
  ])
  expect(save(settingsSnapshot([row({ grade: 6, classNum: 30 })]), { grade: '', classNum: '' }).items).toEqual([
    { type: 'setting.set', input: { key: school, value: blank } },
  ])
  for (const value of ['0', '7', '-1', '1.5', '1e0', '0x1', ' 1 ', true]) {
    expect(save(missing, { ...blank, grade: value })).toEqual({ problem: '年級須為 1 到 6 的整數' })
  }
  for (const value of ['0', '31', '2.1', '3e0']) {
    expect(save(missing, { ...blank, classNum: value })).toEqual({ problem: '班序須為 1 到 30 的整數' })
  }
})

test('原設定交易隔離各班，拒絕過期，同班待送不取代匯出確認值', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    const load = (where, setting) => runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite',
      tx => applyReadRowsInTransaction(tx, where, [setting]))
    await load(scope, row({ grade: 1, classNum: 1 }))
    await load(other, row({ grade: 6, classNum: 6 }))
    const { predicted } = await readSettings(db, scope)
    const plan = draftOperations(draft(predicted, { grade: '2', classNum: '30' }), scope.classId)
    await load(scope, row({ grade: 3, classNum: 2 }, 2))
    expect(await writeSettings(db, scope, plan, () => true)).toMatchObject({ code: 'SETTINGS_STALE' })
    expect(await listOperations(db, scope)).toEqual([])
    const latest = await readSettings(db, scope)
    const next = draftOperations(draft(latest.predicted, { grade: '2', classNum: '30' }), scope.classId)
    expect(await writeSettings(db, scope, next, () => false)).toMatchObject({ code: 'SETTINGS_INACTIVE' })
    expect(await listOperations(db, scope)).toEqual([])
    expect(await writeSettings(db, scope, next, () => true)).toMatchObject({
      kind: 'created', operations: [{ expect: { rev: 2 }, payload: { key: school, value: { grade: 2, classNum: 30 } } }],
    })
    const pending = await readSettings(db, scope)
    expect(pending.pendingSettings).toBe(true)
    expect(confirmedSchoolCommentClass(pending.confirmed)).toEqual({ grade: 3, classNum: 2 })
    expect(confirmedSchoolCommentClass(pending.predicted)).toBeNull()
    expect(confirmedSchoolCommentClass((await readSettings(db, other)).confirmed)).toEqual({ grade: 6, classNum: 6 })
  } finally {
    db.close()
  }
})
