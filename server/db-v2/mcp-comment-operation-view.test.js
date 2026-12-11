import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { openWebTestDatabase } from '../v2/test-support/database.js'
import { addAgentClass } from './test-support/agent-fixtures.js'
import { listAgentViews, quoteViewName, withViewRole } from './test-support/agent-views.js'
import { submit } from './test-support/operations.js'

test.skipIf(!process.env.PPT_TEST_DATABASE_URL)('代理檢視不含 MCP 評語評量正文，既有操作投影照舊', async () => {
  const db = await openWebTestDatabase()
  try {
    const { client } = db
    const { classId, studentId } = await addAgentClass(client)
    const key = { student_id: studentId, semester: '115-1' }
    await client.query("UPDATE ppt.students SET name = '測試01' WHERE class_id = $1", [classId])
    const hash = 'e'.repeat(64)
    await client.query(`
      INSERT INTO ppt_web_state.mcp_tokens (token_id, token_hash, label, class_ids)
      VALUES ($1, $2, '合成權杖', ARRAY[$3])
    `, [randomUUID(), hash, classId])
    const markers = ['合成評語檢視記號', '合成評量檢視記號', '合成過期評語記號', '合成鎖定評語記號', '合成教師評語記號']
    const op = (type, fields, rev = 0) => ({
      op_id: randomUUID(), type, payload: { ...key, ...fields }, expect: { rev },
    })
    const save = op('comment.save', { comment: markers[0] })
    const assess = op('comment_assessment.save', { school_service: markers[1] })
    const lock = op('comment.set_lock', { comment_locked: true, motto_locked: false }, 1)
    const stale = op('comment.save', { comment: markers[2] }, 1)
    const locked = op('comment.save', { comment: markers[3] }, 2)
    const points = { op_id: randomUUID(), type: 'points.adjust', payload: { student_id: studentId, amount: 1 } }
    const operations = [save, assess, lock, stale, locked, points]
    const pool = db.createWebsitePool()
    const { rows: [{ value }] } = await pool.query(
      'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS value',
      [hash, classId, randomUUID(), JSON.stringify(operations)],
    )
    expect(value.receipts.map(({ code }) => code)).toEqual(['OK', 'OK', 'OK', 'STALE_STATE', 'COMMENT_LOCKED', 'OK'])
    const teacher = { ...op('comment.save', { comment: markers[4] }, 2), class_id: classId }
    expect((await submit(client, teacher)).code).toBe('OK')
    const stored = await client.query('SELECT op_id, receipt FROM ppt.operations WHERE class_id = $1', [classId])
    const raw = new Map(stored.rows.map(row => [row.op_id, row.receipt]))

    await withViewRole(db, 'ppt_agent', async agent => {
      for (const view of await listAgentViews(agent)) {
        if (view === 'comments') continue
        const { rows } = await agent.query('SELECT * FROM ppt_agent.' + quoteViewName(view))
        const serialized = JSON.stringify(rows)
        for (const marker of markers) expect(serialized, view).not.toContain(marker)
      }
      const { rows } = await agent.query(
        'SELECT op_id, payload, expect, receipt FROM ppt_agent.operations WHERE class_id = $1', [classId],
      )
      const projected = new Map(rows.map(row => [row.op_id, row]))
      for (const operation of [save, assess, lock, stale, locked]) {
        const { changes, current, ...rest } = raw.get(operation.op_id)
        expect(projected.get(operation.op_id)).toEqual({
          op_id: operation.op_id, payload: key, expect: operation.expect,
          receipt: {
            ...rest,
            ...(changes && { changes: changes.map(({ entity, key, prev_rev, rev }) => ({ entity, key, prev_rev, rev })) }),
            ...(current && { current: { rev: current.rev, last_op_id: current.last_op_id } }),
          },
        })
      }
      expect(projected.get(points.op_id)).toEqual({
        op_id: points.op_id, payload: points.payload, expect: null, receipt: raw.get(points.op_id),
      })
      expect(projected.get(teacher.op_id)).toEqual({
        op_id: teacher.op_id, payload: null, expect: null, receipt: null,
      })
    })
  } finally {
    await db.close()
  }
}, 15000)
