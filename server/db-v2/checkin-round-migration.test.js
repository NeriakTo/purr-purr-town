import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { openTestDatabase } from './test-support/database.js'
import { addClass } from './test-support/operations.js'
import { addTask } from './test-support/submissions.js'

const sqlDirectory = new URL('./sql/', import.meta.url)
const upgradeFile = '995-checkin-rounds.sql'

async function installFiles(client, include) {
  const files = await readdir(sqlDirectory)
  for (const file of files.filter(name => name.endsWith('.sql') && include(name)).sort()) {
    await client.query(await readFile(new URL(file, sqlDirectory), 'utf8'))
  }
}

const installBeforeUpgrade = client => installFiles(client, name => name < upgradeFile)
// 對照庫只裝到本增量為止；之後的增量（例如 996 換掉讀取函式）由各自的遷移測試比對。
const installThroughUpgrade = client => installFiles(client, name => name <= upgradeFile)

async function roundSchema(client) {
  const { rows } = await client.query(`
    SELECT 'relation' AS kind, c.relname AS name,
      jsonb_build_object('owner', pg_get_userbyid(c.relowner), 'acl', c.relacl,
        'index', CASE WHEN c.relkind = 'i' THEN pg_get_indexdef(c.oid) END) AS definition
    FROM pg_class c WHERE c.relnamespace = 'ppt'::regnamespace AND c.relname LIKE 'checkin_rounds%'
    UNION ALL
    SELECT 'column', a.attname,
      jsonb_build_object('type', format_type(a.atttypid, a.atttypmod),
        'required', a.attnotnull, 'identity', a.attidentity,
        'default', pg_get_expr(d.adbin, d.adrelid))
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'ppt.checkin_rounds'::regclass AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'constraint', conname, to_jsonb(pg_get_constraintdef(oid))
    FROM pg_constraint WHERE conrelid = 'ppt.checkin_rounds'::regclass
    UNION ALL
    SELECT 'function', proname,
      jsonb_build_object('definition', pg_get_functiondef(oid), 'acl', proacl, 'owner', pg_get_userbyid(proowner))
    FROM pg_proc WHERE pronamespace = 'ppt'::regnamespace AND proname LIKE '%checkin%'
    ORDER BY kind, name
  `)
  return rows
}

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('點收輪次增量 SQL', () => {
  test('增量交易可回滾，保留既有資料，表、索引、函式與權限和新庫相同', async () => {
    const upgrade = await readFile(new URL(upgradeFile, sqlDirectory), 'utf8')
    const fresh = await openTestDatabase(undefined, installThroughUpgrade)
    try {
      const previous = await openTestDatabase(undefined, installBeforeUpgrade)
      try {
        const { client } = previous
        const { classId } = await addClass(client)
        const taskId = await addTask(client, classId)
        await client.query('SET ROLE ppt_owner')
        expect((await client.query("SELECT to_regclass('ppt.checkin_rounds') AS rounds")).rows[0].rounds).toBeNull()
        await client.query('CREATE INDEX checkin_rounds_latest ON ppt.tasks (task_id)')
        await expect(client.query(upgrade)).rejects.toMatchObject({ code: '42P07' })
        expect((await client.query("SELECT to_regclass('ppt.checkin_rounds') AS rounds")).rows[0].rounds).toBeNull()
        await client.query('DROP INDEX ppt.checkin_rounds_latest')
        await client.query(upgrade)
        expect(await roundSchema(client)).toEqual(await roundSchema(fresh.client))
        expect((await client.query('SELECT task_id FROM ppt.tasks WHERE class_id = $1', [classId])).rows)
          .toEqual([{ task_id: taskId }])
        expect((await client.query('SELECT 1 FROM ppt.checkin_rounds')).rowCount).toBe(0)
      } finally {
        await previous.close()
      }
    } finally {
      await fresh.close()
    }
  }, 15000)
})
