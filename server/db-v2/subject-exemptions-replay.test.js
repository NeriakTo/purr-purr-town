import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { openTestDatabase } from './test-support/database.js'
import { addClass } from './test-support/operations.js'
import { commitOperation, createTask, operation } from './test-support/schoolwork.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const migrations = [
  '091-operation-execution.sql',
  '999-teacher-comment-tags.sql',
  '999-zc-mcp-agent-batches.sql',
  '999-zh-mcp-payroll-settings-reads.sql',
  '999-zi-subject-exemptions.sql',
]
const sqlDirectory = new URL('./sql/', import.meta.url)
const repository = new URL('../../', import.meta.url)
const baselineRevision = 'f0c7979'
const docs = [new URL('./README.md', import.meta.url), new URL('../v2/mcp/README.md', import.meta.url)]
const readMigration = file => readFile(new URL(file, sqlDirectory), 'utf8')

async function installBaseline(client) {
  const files = (await readdir(sqlDirectory)).filter(file => file.endsWith('.sql')).sort()
  for (const file of files) {
    if (file === '999-zi-subject-exemptions.sql') continue
    const sql = migrations.includes(file)
      ? execFileSync('git', ['show', baselineRevision + ':server/db-v2/sql/' + file], { cwd: repository, encoding: 'utf8' })
      : await readMigration(file)
    await client.query(sql)
  }
}

async function snapshot(client, classId) {
  const { rows } = await client.query(`
    SELECT
      (SELECT to_jsonb(st) - 'exempt_subjects' FROM ppt.students AS st WHERE class_id = $1) AS student,
      (SELECT to_jsonb(t) - 'subject' FROM ppt.tasks AS t WHERE class_id = $1) AS task,
      (SELECT to_jsonb(s) FROM ppt.submissions AS s WHERE class_id = $1) AS submission,
      (SELECT jsonb_agg(receipt ORDER BY class_seq) FROM ppt.operations WHERE class_id = $1) AS receipts
  `, [classId])
  return rows
}

async function catalog(client) {
  const functions = await client.query(`
    SELECT pg_get_functiondef(p.oid) AS definition, p.proacl
    FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('ppt', 'ppt_agent')
    ORDER BY n.nspname, p.proname, p.proargtypes
  `)
  const columns = await client.query(`
    SELECT to_jsonb(col) - ARRAY['table_catalog', 'domain_catalog', 'udt_catalog', 'scope_catalog'] AS column
    FROM information_schema.columns AS col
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
    const scripts = await Promise.all(migrations.map(readMigration))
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

  test('兩份換版文件的清單能從起點換版並重套，保留舊收據、資料和版本', async () => {
    for (const doc of docs) {
      const content = await readFile(doc, 'utf8')
      const section = content.split('### 從 `' + baselineRevision + '` 換版')[1]?.split('\n##')[0] ?? ''
      const files = Array.from(section.matchAll(/^\d+\. `([^`]+\.sql)`/gm), ([, file]) => file)
      expect(files, doc.pathname).toEqual(migrations)
    }
    const { client: fresh } = database()
    const baseline = await openTestDatabase(undefined, installBaseline)
    const { client } = baseline
    try {
      const { classId } = await addClass(client, { students: [] })
      const student_id = randomUUID()
      const rules = [{ keyword: '合成舊作業', taskType: '作業' }]
      await commitOperation(client, operation(classId, 'student.add', { student_id, seat_number: 1, name: '測試01' }))
      await commitOperation(client, operation(classId, 'student.set_exempt_rules', { student_id, rules }, { rev: 1 }))
      await commitOperation(client, createTask(classId, { title: '合成舊作業' }))
      const original = await snapshot(client, classId)
      expect(original[0].student.exempt_rules).toEqual(rules)
      expect(original[0].submission.status).toBe('exempt')
      await fresh.query('SET ROLE ppt_owner')
      const installed = await catalog(fresh)
      await client.query('SET ROLE ppt_owner')
      expect(await catalog(client)).not.toEqual(installed)
      const scripts = await Promise.all(migrations.map(readMigration))
      for (let round = 0; round < 2; round += 1) {
        for (const script of scripts) await client.query(script)
        expect(await catalog(client)).toEqual(installed)
        expect(await snapshot(client, classId)).toEqual(original)
        const { rows } = await client.query(`
          SELECT st.exempt_subjects, t.subject
          FROM ppt.students AS st JOIN ppt.tasks AS t USING (class_id) WHERE st.class_id = $1
        `, [classId])
        expect(rows).toEqual([{ exempt_subjects: [], subject: null }])
      }
    } finally {
      await fresh.query('RESET ROLE')
      await baseline.close()
    }
  }, 15000)
})
