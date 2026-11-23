import { afterEach, beforeEach, expect, it } from 'vitest'
import { createReadSync, isBackupOverdue } from './read-sync.js'
import { listLocalClasses } from './read-queries.js'
import { backup, beforeExport, classes, connection, now, requestError, http, scope, testDatabase } from './read-fixtures.js'
import { getClassState, saveClassState } from '../storage/queue-storage.js'
import { listConfirmedRows } from '../data/confirmed-data.js'

let db
beforeEach(async () => { db = await testDatabase() })
afterEach(() => { db.close() })

it('原子套用班級清單，標記缺席，保留已套用序號及建班資料', async () => {
  const missing = { ...scope, classId: '測試缺席班' }
  await saveClassState(db, missing, { notCreated: true, createOpId: '測試建班編號' })
  await saveClassState(db, scope, { seenSeq: 4, appliedSeq: 3 })
  const transport = connection(classes)
  const sync = createReadSync({ db, transport, now })
  expect(await sync.readClasses(scope.accountId)).toEqual({
    kind: 'success', mode: 'classes', presentClassIds: [scope.classId], missingClassIds: [missing.classId],
  })
  expect(JSON.parse(transport.send.mock.calls[0][0].bodyText)).toEqual({})
  const [{ value, rev, last_export_at, class_seq }] = classes.classes
  expect(await listLocalClasses(db, scope.accountId)).toEqual([
    expect.objectContaining({ ...scope, classSummary: value, classSummaryRev: rev, last_export_at,
      listedOnServer: true, classesReadAt: now(), seenSeq: class_seq, appliedSeq: 3 }),
    expect.objectContaining({ ...missing, listedOnServer: false, classesReadAt: now(),
      notCreated: true, createOpId: '測試建班編號' }),
  ])
})

it('最後匯出時間取自伺服器，匯出不套用資料也不推已套用序號', async () => {
  await saveClassState(db, scope, { appliedSeq: 1 })
  const sync = createReadSync({ db, transport: connection(beforeExport, backup, classes), now })
  await sync.readClasses(scope.accountId)
  const initial = await getClassState(db, scope)
  expect(initial.last_export_at).toBeNull()
  expect(isBackupOverdue(initial.last_export_at, now())).toBe(true)
  expect(await sync.exportClass(scope)).toEqual({ kind: 'success', mode: 'export', backup })
  expect(await getClassState(db, scope)).toMatchObject({
    last_export_at: backup.exported_at, appliedSeq: initial.appliedSeq, seenSeq: backup.class_seq,
  })
  expect(await listConfirmedRows(db, scope)).toEqual([])
  await sync.readClasses(scope.accountId)
  expect((await getClassState(db, scope)).last_export_at).toBe(classes.classes[0].last_export_at)
})

it('提醒以相差的整數天數判斷，無效或空值要提醒', () => {
  const day = 86400000
  expect(isBackupOverdue(backup.exported_at, now() - day)).toBe(false)
  expect(isBackupOverdue(backup.exported_at, now() - 1)).toBe(false)
  expect(isBackupOverdue(backup.exported_at, now())).toBe(true)
  expect(isBackupOverdue(null, now())).toBe(true)
  expect(isBackupOverdue('測試無效時間', now())).toBe(true)
})

it('清單任一班級格式錯誤時都不寫入，並辨識錯誤樣本', async () => {
  const transport = connection({ ...classes, classes: [...classes.classes, { class_id: '測試缺欄位' }] },
    http(requestError, 400))
  const sync = createReadSync({ db, transport, now })
  expect(await sync.readClasses(scope.accountId)).toEqual({ kind: 'invalid_response' })
  expect(await listLocalClasses(db, scope.accountId)).toEqual([])
  expect(await sync.readClasses(scope.accountId)).toEqual({ kind: 'invalid_response' })
})
