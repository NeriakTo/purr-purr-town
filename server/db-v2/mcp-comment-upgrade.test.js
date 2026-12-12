import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { openTestDatabase } from './test-support/database.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const revision = '3dcc5ce2'
const repository = new URL('../../', import.meta.url)
const directory = 'server/db-v2/sql/'
const migrations = [
  '091-operation-execution.sql',
  '999-zc-mcp-agent-batches.sql',
  '999-zj-mcp-comment-assessments.sql',
]

function git(...args) {
  return execFileSync('git', args, { cwd: repository, encoding: 'utf8' })
}

async function installBaseline(client) {
  const files = git('ls-tree', '-r', '--name-only', revision, directory).trim().split('\n').sort()
  for (const file of files) await client.query(git('show', `${revision}:${file}`))
}

async function catalog(client) {
  const functions = await client.query(`
    SELECT pg_get_functiondef(p.oid) AS definition, p.proacl, pg_get_userbyid(p.proowner) AS owner
    FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('ppt', 'ppt_agent')
    ORDER BY n.nspname, p.proname, p.proargtypes
  `)
  const views = await client.query(`
    SELECT c.relname, pg_get_viewdef(c.oid) AS definition, c.reloptions, c.relacl,
           pg_get_userbyid(c.relowner) AS owner,
           jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod)) ORDER BY a.attnum) AS columns
    FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE n.nspname = 'ppt_agent' AND c.relkind = 'v'
    GROUP BY c.oid ORDER BY c.relname
  `)
  return { functions: functions.rows, views: views.rows }
}

describeDatabase('正式評語與評量換版', () => {
  const database = useTestDatabase()

  test('文件的同交易換版可重套，函式與代理檢視目錄符合完整安裝', async () => {
    const content = await readFile(new URL('../v2/mcp/README.md', import.meta.url), 'utf8')
    const section = content.split(`### 從 \`${revision}\` 換版`)[1]?.split('\n##')[0] ?? ''
    const files = Array.from(section.matchAll(/^\d+\. `([^`]+\.sql)`/gm), ([, file]) => file)
    expect(files).toEqual(migrations)
    expect(section).toContain('由 `ppt_owner` 在同一交易依序')
    const subjectSection = content.split('### 從 `fa61d49b` 換版')[1]?.split('\n##')[0] ?? ''
    const subjectFiles = Array.from(subjectSection.matchAll(/^\d+\. `([^`]+\.sql)`/gm), ([, file]) => file)
    expect(subjectFiles).toEqual(['999-zi-subject-exemptions.sql'])

    const installed = await catalog(database().client)
    const baseline = await openTestDatabase(undefined, installBaseline)
    try {
      expect(await catalog(baseline.client)).not.toEqual(installed)
      const scripts = await Promise.all(files.map(file => readFile(new URL(directory + file, repository), 'utf8')))
      const subjectScripts = await Promise.all(subjectFiles.map(file => readFile(new URL(directory + file, repository), 'utf8')))
      for (const _ of [1, 2]) {
        await baseline.client.query('BEGIN')
        try {
          await baseline.client.query('SET LOCAL ROLE ppt_owner')
          for (const script of scripts) await baseline.client.query(script)
          await baseline.client.query('COMMIT')
        } catch (error) {
          await baseline.client.query('ROLLBACK')
          throw error
        }
        await baseline.client.query('SET ROLE ppt_owner')
        try {
          for (const script of subjectScripts) await baseline.client.query(script)
        } finally {
          await baseline.client.query('RESET ROLE')
        }
        expect(await catalog(baseline.client)).toEqual(installed)
      }
    } finally {
      await baseline.close()
    }
  }, 20000)
})
