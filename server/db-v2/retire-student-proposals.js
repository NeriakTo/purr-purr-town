import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import pg from 'pg'

function decisionId(classId, originalId) {
  const bytes = createHash('sha256').update(JSON.stringify(['ppt/retire-student-proposals/v1', classId, originalId])).digest()
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.subarray(0, 16).toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

async function readConfirmations(client, classId) {
  const { rows } = await client.query(`
    SELECT confirmation_id, kind, status, created_op_id, processed_op_id, task_id, student_id, proposed_status, rev
    FROM ppt.confirmations WHERE class_id = $1 ORDER BY confirmation_id
  `, [classId])
  return rows
}

function tally(rows) {
  const counts = {}
  for (const { kind, status } of rows) {
    const key = kind + '/' + status
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

export async function retireStudentProposals(client, { classId, teacherId, apply = false }) {
  if (!classId || !teacherId) throw new Error('須指定原班級及有權限的教師帳號')
  const actor = { kind: 'teacher', id: teacherId }
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  try {
    const { rows: [lock] } = await client.query('SELECT ppt.lock_authorized_class($1, $2) AS allowed', [classId, actor])
    if (!lock.allowed) throw new Error('教師帳號無權處理這個班級')
    const rows = await readConfirmations(client, classId)
    const plan = rows.filter(row => row.kind === 'leader_proposal' && row.status === 'pending').map(original => ({
      original,
      operation: {
        op_id: decisionId(classId, original.confirmation_id), class_id: classId, type: 'confirmation.reject',
        payload: { confirmation_id: original.confirmation_id },
      },
    }))
    if (!apply) {
      await client.query('ROLLBACK')
      return { classId, applied: false, before: tally(rows), pending: plan.length, plan }
    }

    const decisions = new Map()
    for (const { original, operation } of plan) {
      const { rows: [{ receipt }] } = await client.query('SELECT ppt.submit_operation($1, $2) AS receipt', [operation, actor])
      if (receipt.status !== 'committed' || receipt.op_id !== operation.op_id ||
          receipt.result.transactions.length !== 0 || receipt.changes.length !== 1 ||
          receipt.changes[0].entity !== 'confirmation' ||
          receipt.changes[0].key.confirmation_id !== original.confirmation_id ||
          receipt.changes[0].value.status !== 'rejected') throw new Error('拒絕收據與原項目不符')
      decisions.set(original.confirmation_id, receipt)
    }

    const after = await readConfirmations(client, classId)
    const current = new Map(after.map(row => [row.confirmation_id, row]))
    if (rows.length !== after.length || rows.some(row => {
      const now = current.get(row.confirmation_id)
      const receipt = decisions.get(row.confirmation_id)
      const expected = receipt
        ? { ...row, status: 'rejected', processed_op_id: receipt.op_id, rev: row.rev + 1 }
        : row
      return JSON.stringify(now) !== JSON.stringify(expected)
    })) throw new Error('讀回數量或原始內容不符')
    await client.query('COMMIT')
    return {
      classId, applied: true, before: tally(rows), after: tally(after), pending: 0,
      decisions: plan.map(item => ({ ...item, receipt: decisions.get(item.original.confirmation_id) })),
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    class: { type: 'string' }, teacher: { type: 'string' }, apply: { type: 'boolean' },
  } })
  const connectionString = process.env.PPT_PROPOSAL_RETIREMENT_DATABASE_URL
  if (!connectionString) throw new Error('須提供換版資料庫連線')
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    const report = await retireStudentProposals(client, { classId: values.class, teacherId: values.teacher, apply: values.apply })
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  } finally {
    await client.end()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('換版清查失敗', error.code ?? error.message)
    process.exitCode = 1
  })
}
