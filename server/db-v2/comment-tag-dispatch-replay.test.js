import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const migration = new URL('./sql/999-teacher-comment-tags.sql', import.meta.url)
const functionCatalog = `
  SELECT pg_get_functiondef(p.oid) AS definition, p.proacl
  FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('ppt', 'ppt_agent')
  ORDER BY n.nspname, p.proname, p.proargtypes
`

async function asOwner(client, run) {
  await client.query('BEGIN')
  try {
    await client.query('SET LOCAL ROLE ppt_owner')
    await run()
  } finally {
    await client.query('ROLLBACK')
  }
}

describeDatabase('共用快速標籤的分派鏈重套', () => {
  const database = useTestDatabase()

  test('共用快速標籤在科目層及下一層包裝內仍可重套，函式與權限保持一致', async () => {
    const { client } = database()
    const script = await readFile(migration, 'utf8')
    await asOwner(client, async () => {
      await client.query(`
        ALTER FUNCTION ppt.operation_definition(jsonb) RENAME TO operation_definition_before_test;
        CREATE FUNCTION ppt.operation_definition(p_type jsonb)
        RETURNS TABLE (roles text[], expect_mode text)
        LANGUAGE sql SET search_path = pg_catalog, ppt, pg_temp
        AS $$ SELECT * FROM ppt.operation_definition_before_test(p_type) $$;
      `)
      const installed = (await client.query(functionCatalog)).rows
      await client.query(script)
      expect((await client.query(functionCatalog)).rows).toEqual(installed)
    })
  })

  test('科目包裝保留時，標籤前置函式缺席仍會拒絕重套', async () => {
    const { client } = database()
    const script = await readFile(migration, 'utf8')
    await asOwner(client, async () => {
      await client.query('DROP FUNCTION ppt.operation_definition_before_comment_quick_tags(jsonb)')
      await expect(client.query(script)).rejects.toThrow('共用快速標籤遷移的分派前置不完整')
    })
  })

  test('科目包裝保留時，繞過標籤層仍會拒絕重套', async () => {
    const { client } = database()
    const script = await readFile(migration, 'utf8')
    await asOwner(client, async () => {
      await client.query(`
        CREATE OR REPLACE FUNCTION ppt.operation_definition_before_exempt_subjects(p_type jsonb)
        RETURNS TABLE (roles text[], expect_mode text)
        LANGUAGE sql SET search_path = pg_catalog, ppt, pg_temp
        AS $$ SELECT * FROM ppt.operation_definition_before_assessment(p_type) $$;
      `)
      await expect(client.query(script)).rejects.toThrow('共用快速標籤遷移的分派鏈不一致')
    })
  })
})
