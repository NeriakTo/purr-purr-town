import { beforeAll, expect, it, vi } from 'vitest'
import { importConvertedClass, verifyImportedClass } from './import/index.js'
import { verifiedColumns } from './import/verify.js'
import { commentSource } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

it('核對拒絕的計畫時不查詢資料庫', async () => {
  const client = { query: vi.fn() }
  const converted = convertForImport(commentSource(), {})
  expect(await verifyImportedClass(client, converted, importOptions))
    .toEqual({ ok: false, reason: 'PLAN_REJECTED' })
  expect(client.query).not.toHaveBeenCalled()
})

describeDatabase('匯入後核對', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importClass(source = commentSource()) {
    const converted = convertForImport(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    return { converted, classId: result.class_id, counts: result.counts }
  }

  it('剛匯入的班級十二張表都一致，其他班級不算多列', async () => {
    const source = commentSource()
    const comments = source.data.students[0].comments
    comments['115-2'] = { ...comments['115-1'], motto: '【虛構下學期箴言】' }
    const { converted } = await importClass(source)
    await importClass()
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: true, mismatches: [],
      checked: {
        classes: 1, class_ownership: 1, migration_batches: 1, students: 1, accounts: 1, transactions: 0,
        groups: 1, announcements: 1, seating: 1, comments: 2, tasks: 0, submissions: 0, effects: 0,
        rules: 6, rule_versions: 6, settings_entries: 5, products: 6, inventory_items: 0, jobs: 3, daily_duties: 0,
      },
    })
  })

  it.each([
    ['students', 'name', '【虛構不同姓名】', 'students', 'student_id'],
    ['groups', 'name', '【虛構不同小組】', 'groups', 'group_key'],
    ['announcements', 'text', '【虛構不同公告】', 'announcements', 'announcement_id'],
    ['seating', 'seats', '{}', 'classes', 'class_id'],
    ['comments', 'motto', '【虛構不同箴言】', 'comments', 'student_id'],
  ])('抓到 %s.%s 的單欄差異且只回位置', async (table, field, value, sourceTable, keyField) => {
    const { converted, classId, counts } = await importClass()
    await owner.query(`UPDATE ppt.${table} SET ${field} = $2 WHERE class_id = $1`, [classId, value])
    const row = converted.rows[sourceTable][0]
    const key = { [keyField]: row[keyField] ?? row.id }
    if (table === 'comments') key.semester = row.semester
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: counts, mismatches: [{ table, key, field, kind: 'different' }],
    })
  })

  it('抓到少一列評語', async () => {
    const { converted, classId, counts } = await importClass()
    await owner.query('DELETE FROM ppt.comments WHERE class_id = $1', [classId])
    const { student_id, semester } = converted.rows.comments[0]
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: { ...counts, comments: 0 },
      mismatches: [{ table: 'comments', key: { student_id, semester }, field: null, kind: 'missing' }],
    })
  })

  it('抓到多一列公告', async () => {
    const { converted, classId, counts } = await importClass()
    await owner.query(
      'INSERT INTO ppt.announcements (class_id, announcement_id, text) VALUES ($1, $2, $3)',
      [classId, '測試02', '【虛構多出的公告】'],
    )
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: counts,
      mismatches: [{ table: 'announcements', key: { announcement_id: '測試02' }, field: null, kind: 'extra' }],
    })
  })

  it('核對欄位涵蓋二十張表的每一欄，唯獨批次的匯入時間除外', async () => {
    const tables = [
      'classes', 'class_ownership', 'migration_batches', 'students', 'accounts', 'transactions',
      'groups', 'announcements', 'seating', 'comments', 'tasks', 'submissions', 'effects',
      'rules', 'rule_versions', 'settings_entries', 'products', 'inventory_items', 'jobs', 'daily_duties',
    ]
    const { rows } = await owner.query(`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'ppt' AND table_name = ANY($1)
        AND NOT (table_name = 'migration_batches' AND column_name = 'imported_at')
      ORDER BY column_name
    `, [tables])
    expect(Object.keys(verifiedColumns).sort()).toEqual(tables.sort())
    for (const table of tables) {
      expect([...verifiedColumns[table]].sort()).toEqual(
        rows.filter(row => row.table_name === table).map(row => row.column_name),
      )
    }
  })
})
