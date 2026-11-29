import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { openTestDatabase } from './test-support/database.js'
import { addClass, teacher } from './test-support/operations.js'
import { addTask, addSubmission, setStatus } from './test-support/submissions.js'

const directory = new URL('./sql/', import.meta.url)
const upgradeFile = '996-checkin-undo-eligibility.sql'

async function installBeforeUpgrade(client) {
  const files = await readdir(directory)
  for (const file of files.filter(name => name.endsWith('.sql') && name < upgradeFile).sort()) {
    await client.query(await readFile(new URL(file, directory), 'utf8'))
  }
}

const signature = 'ppt.read_checkin_round(text, text, text, jsonb)'
async function reader(client) {
  const { rows: [row] } = await client.query(`
    SELECT pg_get_functiondef($1::regprocedure) AS definition,
      has_function_privilege('ppt_web', $1, 'EXECUTE') AS website,
      has_function_privilege('ppt_agent', $1, 'EXECUTE') AS agent,
      has_function_privilege('ppt_backup', $1, 'EXECUTE') AS backup,
      has_function_privilege('public', $1, 'EXECUTE') AS public
  `, [signature])
  return row
}

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('點收復原資格增量 SQL', () => {
  test('保留既有原輪與收據，升級後的讀取函式及授權和新庫相同', async () => {
    const upgrade = await readFile(new URL(upgradeFile, directory), 'utf8')
    const previous = await openTestDatabase(undefined, installBeforeUpgrade)
    try {
      const { client } = previous
      const { classId, studentIds: [studentId] } = await addClass(client)
      const taskId = await addTask(client, classId)
      const assignment = { classId, taskId, studentId }
      await addSubmission(client, assignment)
      const op = setStatus(assignment, 'missing')
      const actor = teacher
      const snapshot = { v: 1, round_id: op.op_id, task_id: taskId, title: '測試作業1',
        view_date: '2026-11-22', device_created_at: '2026-11-22T08:00:00.000Z', skipped: [],
        originals: [{ op_id: op.op_id, student_id: studentId, name: '測試01', seat: 1,
          mark: 'missing', before: 'pending', automatic: false, estimated_deduction: null }],
      }
      await client.query('SET ROLE ppt_owner')
      const { rows: [{ receipt }] } = await client.query(
        'SELECT ppt.submit_checkin_operation($1, $2, $3) AS receipt', [op, actor, snapshot],
      )
      expect(receipt.status).toBe('committed')
      async function read() {
        const { rows: [{ result }] } = await client.query('SELECT ppt.read_checkin_round($1, $2, $3, $4) AS result',
          [classId, taskId, op.op_id, actor])
        return result
      }
      const before = await read()
      expect(before).not.toHaveProperty('undo_eligibility')
      await client.query(upgrade)
      expect(await read()).toEqual({ ...before, undo_eligibility: [{ op_id: op.op_id, code: 'OK' }] })
      const fresh = await openTestDatabase()
      try {
        expect(await reader(client)).toEqual(await reader(fresh.client))
        expect(await reader(client)).toMatchObject({ website: true, agent: false, backup: false, public: false })
      } finally {
        await fresh.close()
      }
    } finally {
      await previous.close()
    }
  }, 15000)
})
