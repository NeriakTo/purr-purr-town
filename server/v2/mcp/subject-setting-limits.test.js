import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { addAgentClass } from '../../db-v2/test-support/agent-fixtures.js'
import { describeDatabase } from '../../db-v2/test-support/suite.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'
import { createMcpTools } from './tools.js'

const legalSubjects = ['合成科目']
const invalidValues = [
  ['51 項', Array.from({ length: 51 }, (_, index) => '合成科目' + (index + 1))],
  ['51 字', ['科'.repeat(51)]],
  ['只有空白', ['   ']],
]
const receipt = ({ op_id }, status, code, class_seq) => ({
  op_id, status, code, class_seq, replayed: false,
})
const reply = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data })

describeDatabase('小野的班級科目清單限制', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function fixture() {
    const { classId } = await addAgentClass(database.client, 0)
    const pool = database.createWebsitePool()
    let secret
    await runTokenCommand(pool, ['issue', '--label', '合成科目設定', '--class', classId], value => { secret = value })
    const hash = hashMcpToken(secret)
    const tools = createMcpTools(pool)
    const call = (name, args = {}) => tools.call(tools.findTool(name), { hash, class_ids: [classId] },
      { class_id: classId, ...args }, 1)
    const write = (op, call_id) => call('submit_operations', { call_id, ops: [op] })
    return { call, write }
  }

  test.each(invalidValues)('小野可儲存合法科目，送出%s則留拒絕收據且讀回原清單', async (_, value) => {
    const f = await fixture()
    const original = {
      op_id: randomUUID(), type: 'setting.set',
      payload: { key: 'subjects', value: legalSubjects }, expect: { rev: 0 },
    }
    const firstCallId = randomUUID()
    expect(await f.write(original, firstCallId)).toEqual(reply({
      call_id: firstCallId, receipts: [receipt(original, 'committed', 'OK', 1)],
    }))
    const op = { ...original, op_id: randomUUID(), payload: { key: 'subjects', value }, expect: { rev: 1 } }
    const callId = randomUUID()
    expect(await f.write(op, callId)).toEqual(reply({
      call_id: callId, receipts: [receipt(op, 'rejected', 'INVALID_PAYLOAD', null)],
    }))
    expect(await f.call('get_settings')).toEqual(reply({
      settings: [{ ...original.payload, rev: 1, last_op_id: original.op_id }], next_cursor: null,
    }))
  })
})
