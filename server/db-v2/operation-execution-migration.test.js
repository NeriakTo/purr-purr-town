import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { authorizeAgent } from './test-support/agent.js'
import { openTestDatabase } from './test-support/database.js'
import { addClass, adjustment, submit } from './test-support/operations.js'
import { agentSubmitAs, connectAsRole } from './test-support/roles.js'

const directory = new URL('./sql/', import.meta.url)

async function installBefore(client, nextFile) {
  const files = await readdir(directory)
  for (const file of files.filter(name => name.endsWith('.sql') && name < nextFile).sort()) {
    await client.query(await readFile(new URL(file, directory), 'utf8'))
  }
}

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('分段安裝的舊操作入口', () => {
  test('安裝到 346 即可從舊提交入口加分', async () => {
    const database = await openTestDatabase(undefined, client => installBefore(client, '350-batch-undo.sql'))
    try {
      const { client } = database
      const target = await addClass(client)
      const receipt = await submit(client, adjustment(target, 12))
      expect(receipt).toMatchObject({ status: 'committed', code: 'OK', class_seq: 1 })
    } finally {
      await database.close()
    }
  }, 15000)

  test('安裝到 999-zb 之前，舊小野入口仍逐筆拒絕自由加分', async () => {
    const database = await openTestDatabase(undefined, client => installBefore(client, '999-zb-mcp-submit.sql'))
    try {
      const target = await addClass(database.client)
      await authorizeAgent(database.client, target.classId)
      const agent = await connectAsRole(database, 'ppt_agent')
      const op = adjustment(target, 12)
      const receipt = await agentSubmitAs(agent, target.classId, [{ op_id: op.op_id, type: op.type, payload: op.payload }])
      expect(receipt.receipts).toMatchObject([{ op_id: op.op_id, status: 'rejected', code: 'FORBIDDEN_ROLE' }])
    } finally {
      await database.close()
    }
  }, 15000)
})
