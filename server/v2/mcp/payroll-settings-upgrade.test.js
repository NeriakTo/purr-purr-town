import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { describeDatabase, useTestDatabase } from '../../db-v2/test-support/suite.js'

const signatures = `
  SELECT n.nspname, p.proname, pg_get_functiondef(p.oid) AS definition,
    pg_get_function_identity_arguments(p.oid) AS arguments, p.proacl
  FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('ppt', 'ppt_agent') AND p.proname IN (
    'mcp_operation_registry', 'mcp_operation_allowed', 'execute_claimed_operation', 'submit_locked_operation',
    'mcp_can_undo_member', 'mcp_get_agent_batches', 'mcp_get_rule_catalog',
    'mcp_get_jobs', 'mcp_get_duties', 'mcp_get_settings'
  )
  ORDER BY n.nspname, p.proname, p.pronargs
`

describeDatabase('規則職務值日與設定換版', () => {
  const db = useTestDatabase()

  test('從 9505d7f 依換版清單分段安裝與完整安裝的函式及權限一致', async () => {
    const { client } = db()
    const document = await readFile(new URL('./README.md', import.meta.url), 'utf8')
    const section = document.split('### 從 `9505d7f` 換版')[1]?.split('\n##')[0] ?? ''
    const files = Array.from(section.matchAll(/^\d+\. `([^\x60]+\.sql)`/gm), ([, file]) => file)
    expect(files).toEqual([
      '091-operation-execution.sql', '999-zc-mcp-agent-batches.sql', '999-zh-mcp-payroll-settings-reads.sql',
    ])
    const installed = (await client.query(signatures)).rows
    expect(installed.map(({ proname }) => proname)).toEqual([
      'execute_claimed_operation', 'execute_claimed_operation', 'mcp_can_undo_member',
      'mcp_operation_allowed', 'mcp_operation_registry', 'submit_locked_operation', 'submit_locked_operation',
      'mcp_get_agent_batches', 'mcp_get_duties', 'mcp_get_jobs', 'mcp_get_rule_catalog', 'mcp_get_settings',
    ])
    await client.query('BEGIN')
    try {
      await client.query(`
        SET LOCAL ROLE ppt_owner;
        DROP FUNCTION ppt_agent.mcp_get_rule_catalog(text, text, text, integer),
          ppt_agent.mcp_get_jobs(text, text, text, integer),
          ppt_agent.mcp_get_duties(text, text, text, text, integer), ppt_agent.mcp_get_settings(text, text);
      `)
      const previous = {
        mcp_operation_registry: "VALUES ('submission.set_status'::text, false)",
        execute_claimed_operation: 'BEGIN RETURN NULL; END;',
        mcp_get_agent_batches: 'BEGIN RETURN; END;',
      }
      for (const { proname, definition, arguments: args } of installed) {
        if (proname === 'execute_claimed_operation' && !args.includes('p_mcp boolean')) continue
        if (Object.hasOwn(previous, proname)) {
          await client.query(definition.replace(/(\$function\$)[\s\S]*\1/, (_, tag) => tag + previous[proname] + tag))
        }
      }
      expect((await client.query(signatures)).rows).not.toEqual(installed)
      for (const file of files) {
        await client.query(await readFile(new URL('../../db-v2/sql/' + file, import.meta.url), 'utf8'))
      }
      expect((await client.query(signatures)).rows).toEqual(installed)
    } finally {
      await client.query('ROLLBACK')
    }
  })
})
