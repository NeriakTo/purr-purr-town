import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { openTestDatabase } from './test-support/database.js'

const directory = new URL('./sql/', import.meta.url)
const upgradeFile = '997-teacher-pin.sql'

async function installPrevious(client) {
  const files = await readdir(directory)
  for (const file of files.filter(name => name.endsWith('.sql') && name < upgradeFile).sort()) {
    await client.query(await readFile(new URL(file, directory), 'utf8'))
  }
}

async function grants(client) {
  return (await client.query(`
    SELECT role, has_schema_privilege(role, 'ppt_teacher_auth', 'USAGE') AS usable,
      has_table_privilege(role, 'ppt_teacher_auth.pins', 'SELECT') AS readable,
      has_table_privilege(role, 'ppt_teacher_auth.pins', 'INSERT') AS writable,
      has_table_privilege(role, 'ppt_teacher_auth.pins', 'UPDATE') AS replaceable
    FROM unnest(ARRAY['ppt_web', 'ppt_agent', 'ppt_backup', 'public']) AS role
  `)).rows
}

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('教師 PIN 增量 SQL', () => {
  test('就地升級與新庫權限相同，只有教師網站連線角色可讀寫', async () => {
    const upgrade = await readFile(new URL(upgradeFile, directory), 'utf8')
    const previous = await openTestDatabase(undefined, installPrevious)
    try {
      await previous.client.query('SET ROLE ppt_owner')
      await previous.client.query(upgrade)
      const fresh = await openTestDatabase()
      try {
        const actual = await grants(previous.client)
        expect(actual).toEqual(await grants(fresh.client))
        expect(actual).toEqual(['ppt_web', 'ppt_agent', 'ppt_backup', 'public'].map(role => ({
          role, ...Object.fromEntries(['usable', 'readable', 'writable', 'replaceable'].map(key => [key, role === 'ppt_web'])),
        })))
      } finally {
        await fresh.close()
      }
    } finally {
      await previous.close()
    }
  }, 15000)
})
