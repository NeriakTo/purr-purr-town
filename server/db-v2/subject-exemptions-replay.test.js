import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const migrations = [
  '091-operation-execution.sql',
  '999-teacher-comment-tags.sql',
  '999-zc-mcp-agent-batches.sql',
  '999-zi-subject-exemptions.sql',
]

async function catalog(client) {
  const functions = await client.query(`
    SELECT pg_get_functiondef(p.oid) AS definition, p.proacl
    FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('ppt', 'ppt_agent')
    ORDER BY n.nspname, p.proname, p.proargtypes
  `)
  const columns = await client.query(`
    SELECT col.* FROM information_schema.columns AS col
    JOIN pg_namespace AS n ON n.nspname = col.table_schema
    JOIN pg_class AS c ON c.relnamespace = n.oid AND c.relname = col.table_name
    WHERE col.table_schema IN ('ppt', 'ppt_agent') AND c.relkind IN ('r', 'p')
    ORDER BY col.table_schema, col.table_name, col.ordinal_position
  `)
  return { functions: functions.rows, columns: columns.rows }
}

describeDatabase('科目免交換版重套', () => {
  const database = useTestDatabase()

  test('完整安裝後重套換版清單兩輪，各輪的函式、權限與資料表欄位都相同', async () => {
    const { client } = database()
    const scripts = await Promise.all(migrations.map(file =>
      readFile(new URL('./sql/' + file, import.meta.url), 'utf8')))
    await client.query('BEGIN')
    try {
      await client.query('SET LOCAL ROLE ppt_owner')
      const installed = await catalog(client)
      for (let round = 0; round < 2; round += 1) {
        for (const script of scripts) await client.query(script)
        expect(await catalog(client)).toEqual(installed)
      }
    } finally {
      await client.query('ROLLBACK')
    }
  })
})
