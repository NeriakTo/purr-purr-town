import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { describeDatabase, useTestDatabase } from '../../db-v2/test-support/suite.js'

const signatures = `
  SELECT n.nspname, p.proname, pg_get_functiondef(p.oid) AS definition, p.proacl
  FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('ppt', 'ppt_agent') AND p.proname IN (
    'mcp_operation_registry', 'mcp_operation_allowed', 'execute_claimed_operation', 'submit_locked_operation',
    'require_undoable_target', 'mask_mcp_batch_receipts',
    'mcp_can_undo_member', 'mcp_get_agent_batches', 'mcp_get_transactions', 'mcp_get_products', 'mcp_get_backpacks'
  )
  ORDER BY n.nspname, p.proname, p.pronargs
`

describeDatabase('交易與商店換版', () => {
  const db = useTestDatabase()

  test('照 7768f50 的換版清單分段套用，簽名、函式定義與權限等同完整安裝', async () => {
    const { client } = db()
    const installed = (await client.query(signatures)).rows
    const document = await readFile(new URL('./README.md', import.meta.url), 'utf8')
    const section = document.split('### 從 `7768f50` 換版')[1]?.split('\n##')[0] ?? ''
    const files = Array.from(section.matchAll(/^\d+\. `([^\x60]+\.sql)`/gm), ([, file]) => file)
    expect(files).toEqual([
      '091-operation-execution.sql', '340-undo-operation.sql', '999-zb-mcp-submit.sql',
      '999-zc-mcp-agent-batches.sql', '999-ze-mcp-ledger-shop-reads.sql',
    ])
    await client.query('BEGIN')
    try {
      await client.query(`
        SET LOCAL ROLE ppt_owner;
        DROP FUNCTION ppt_agent.mcp_get_transactions(text, text, text, text, text, integer),
          ppt_agent.mcp_get_products(text, text, text, integer),
          ppt_agent.mcp_get_backpacks(text, text, text, integer, text, integer);
      `)
      // 讓既有函式保留原簽名及 ACL，但失去這版行為，驗證清單逐一更新。
      const marker = {
        mcp_operation_registry: "VALUES ('submission.set_status'::text, false)",
        require_undoable_target: 'BEGIN RETURN; END;',
        mask_mcp_batch_receipts: 'BEGIN RETURN p_result; END;',
        mcp_get_agent_batches: 'BEGIN RETURN; END;',
      }
      for (const { proname, definition } of installed) {
        if (Object.hasOwn(marker, proname)) {
          await client.query(definition.replace(/(\$function\$)[\s\S]*\1/, (_, tag) => tag + marker[proname] + tag))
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
