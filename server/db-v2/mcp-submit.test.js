import { createHash, randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { beforeAll, expect, it } from 'vitest'
import { install as installWebState } from '../v2/install.js'
import { agentCallRow, addAgentClass, addAgentTask, addManualRule, agentApplyRule } from './test-support/agent-fixtures.js'
import { heldMemberRows, holdAgentBatch } from './test-support/agent-held.js'
import { revokeViewAuthorization, withViewRole } from './test-support/agent-views.js'
import { batchUndo } from './test-support/batch-undo.js'
import { confirm, confirmationsFor, propose, submissionData } from './test-support/confirmations.js'
import { adjustment, addClass } from './test-support/operations.js'
import { agentSubmitAs, connectAsRole } from './test-support/roles.js'
import { commitOperation } from './test-support/schoolwork.js'
import { setStatus, submissionRow } from './test-support/submissions.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { reverse } from './test-support/transactions.js'
import { undo } from './test-support/undo.js'

const ok = { status: 'committed', code: 'OK', class_seq: expect.any(Number) }
const rejection = code => ({ status: 'rejected', code, class_seq: null })
const retry = code => ({ status: 'retry', code })
const replaceId = op => ({ ...op, op_id: randomUUID() })

async function send(client, hash, classId, ops, callId = randomUUID(), note = null) {
  const entries = ops.map(({ op_id, type, payload, expect }) => ({ op_id, type, payload, expect }))
  const { rows: [{ receipt }] } = await client.query(
    'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, $4, $5::jsonb) AS receipt',
    [hash, classId, callId, note, JSON.stringify(entries)],
  )
  return receipt
}

async function seedToken(client, classes) {
  const tokenId = randomUUID()
  const hash = createHash('sha256').update(randomUUID()).digest('hex')
  await client.query(`
    INSERT INTO ppt_web_state.mcp_tokens(token_id, token_hash, label, class_ids)
    VALUES ($1, $2, '合成權杖', $3)
  `, [tokenId, hash, classes])
  return { tokenId, hash }
}

async function waitForLock(client, waiter, blocker) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows: [{ blocked }] } = await client.query(
      'SELECT $1 = ANY(pg_blocking_pids($2)) AS blocked', [blocker.processID, waiter.processID],
    )
    if (blocked) return
    await setTimeout(10)
  }
  throw new Error('等待測試交易取得鎖逾時')
}

describeDatabase('小野 MCP 固定直寫', () => {
  const db = useTestDatabase()

  beforeAll(async () => {
    await withViewRole(db(), 'ppt_owner', installWebState)
  })

  async function fixture(count = 1) {
    const { client } = db()
    const target = await addAgentClass(client, count)
    return { ...target, ...await seedToken(client, [target.classId]) }
  }

  it('SQL 拒絕錯誤、過期、撤銷及單邊授權的權杖', async () => {
    const { client } = db()
    const allowed = await addAgentClass(client)
    const classOnly = await addAgentClass(client)
    const tokenOnly = await addClass(client)
    const { hash } = await seedToken(client, [allowed.classId, tokenOnly.classId])
    await withViewRole(db(), 'ppt_web', async web => {
      for (const target of [classOnly, tokenOnly]) {
        expect(await send(web, hash, target.classId, [adjustment(target, 1)])).toMatchObject(retry('CLASS_FORBIDDEN'))
      }
      const op = adjustment(allowed, 1)
      expect(await send(web, '錯誤雜湊', allowed.classId, [op])).toMatchObject(retry('CLASS_FORBIDDEN'))
      const expired = await seedToken(client, [allowed.classId])
      await client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = created_at WHERE token_hash = $1', [expired.hash])
      expect(await send(web, expired.hash, allowed.classId, [op])).toMatchObject(retry('CLASS_FORBIDDEN'))
      const revoked = await seedToken(client, [allowed.classId])
      await client.query('UPDATE ppt_web_state.mcp_tokens SET revoked_at = now() WHERE token_hash = $1', [revoked.hash])
      expect(await send(web, revoked.hash, allowed.classId, [op])).toMatchObject(retry('CLASS_FORBIDDEN'))
      await revokeViewAuthorization(client, allowed.classId)
      expect(await send(web, hash, allowed.classId, [op])).toMatchObject(retry('CLASS_FORBIDDEN'))
      expect((await submissionData(client, allowed.classId)).transactions).toBeNull()
    })
  })

  it('只放行登記操作並保存拒絕收據、固定身分及非祕密權杖編號', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash, tokenId } = target
    const adjust = adjustment(target, 15)
    const otherClass = await addAgentClass(client)
    const reverseOp = reverse(classId, randomUUID(), 5)
    const closedOp = confirm(classId, randomUUID(), 'confirmation.reject')
    const foreign = adjustment({ classId, studentId: otherClass.studentId }, 5)
    const callId = randomUUID()
    const result = await withViewRole(db(), 'ppt_web', web =>
      send(web, hash, classId, [adjust, reverseOp, closedOp, foreign], callId))
    expect(result.receipts).toMatchObject([
      ok, rejection('FORBIDDEN_ROLE'), rejection('FORBIDDEN_ROLE'), rejection('SCOPE_FORBIDDEN'),
    ])
    const { rows } = await client.query(`
      SELECT op_id, actor_kind, actor_id, status, code, batch_id, payload
      FROM ppt.operations WHERE batch_id = $1
    `, [callId])
    expect(rows).toHaveLength(4)
    for (const row of rows) {
      expect(row).toMatchObject({ actor_kind: 'agent', actor_id: 'agent', batch_id: callId })
      expect(JSON.stringify(row)).not.toContain(hash)
      expect(row.code).toBe(result.receipts.find(item => item.op_id === row.op_id).code)
    }
    expect(await agentCallRow(client, callId)).toMatchObject({ mcp_token_id: tokenId, held_inputs: null })
    expect((await submissionData(client, classId)).transactions).toHaveLength(1)
    const legacy = await withViewRole(db(), 'ppt_agent', agent =>
      agentSubmitAs(agent, classId, [replaceId(adjust)]))
    expect(legacy.receipts).toMatchObject([rejection('FORBIDDEN_ROLE')])
  })

  it('批次重送核對班級、順序及內容，操作重送核對內容與原操作者', async () => {
    const target = await fixture()
    const { classId, hash } = target
    await withViewRole(db(), 'ppt_web', async web => {
      const ops = [adjustment(target, 8), adjustment(target, 9)]
      const callId = randomUUID()
      const first = await send(web, hash, classId, ops, callId)
      expect(first.receipts).toMatchObject([ok, ok])
      expect(await send(web, hash, classId, ops, callId)).toEqual({
        ...first, receipts: first.receipts.map(receipt => ({ ...receipt, replayed: true })),
      })
      expect(await send(web, hash, classId, ops.toReversed(), callId)).toMatchObject(retry('CALL_ID_REUSED'))
      const change = { ...ops[0], payload: { ...ops[0].payload, amount: 10 } }
      expect(await send(web, hash, classId, [change, ops[1]], callId)).toMatchObject(retry('CALL_ID_REUSED'))
      expect((await send(web, hash, classId, [change])).receipts).toMatchObject([retry('OP_ID_REUSED')])
      const teacherOp = adjustment(target, 11)
      await commitOperation(web, teacherOp)
      expect((await send(web, hash, classId, [teacherOp])).receipts).toMatchObject([retry('OP_ID_REUSED')])
    })
  })

  it('超過舊單批、十分鐘、單筆與每日點數門檻仍成立且沒有新暫緩', async () => {
    const { client } = db()
    const { classId, studentIds, hash } = await fixture(11)
    const result = await withViewRole(db(), 'ppt_web', web => send(web, hash, classId,
      studentIds.map(studentId => adjustment({ classId, studentId }, 301))))
    expect(result.receipts).toMatchObject(Array(11).fill(ok))
    expect(await confirmationsFor(client, classId)).toEqual([])
    expect((await submissionData(client, classId)).accounts.map(account => account.balance)).toEqual(Array(11).fill(301))
  })

  it('規則防同批重複、臺灣當日未沖回交易及歷史待確認', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash } = target
    const teacherRule = agentApplyRule(target, await addManualRule(client, classId))
    const teacherReceipt = await commitOperation(client, teacherRule)
    const direct = agentApplyRule(target, await addManualRule(client, classId))
    const held = agentApplyRule(target, await addManualRule(client, classId, 201))
    const legacy = await withViewRole(db(), 'ppt_agent', agent => agentSubmitAs(agent, classId, [held]))
    expect(legacy.receipts).toMatchObject([{ status: 'held', code: 'HELD_FOR_TEACHER' }])
    await withViewRole(db(), 'ppt_web', async web => {
      const attempt = await send(web, hash, classId,
        [direct, replaceId(direct), replaceId(teacherRule), replaceId(held)])
      expect(attempt.receipts).toMatchObject([ok, ...Array(3).fill(rejection('INVALID_TRANSITION'))])
      expect((await send(web, hash, classId, [replaceId(direct)])).receipts)
        .toMatchObject([rejection('INVALID_TRANSITION')])
      await commitOperation(web, reverse(classId, teacherReceipt.result.transactions[0], 5))
      expect((await send(web, hash, classId, [replaceId(teacherRule)])).receipts).toMatchObject([ok])
      await commitOperation(web, undo(classId, direct.op_id))
      expect(await send(web, hash, classId, [direct])).toMatchObject({ receipts: [{ ...ok, replayed: true }] })
      expect((await send(web, hash, classId, [replaceId(direct)])).receipts).toMatchObject([ok])
    })
    expect(await confirmationsFor(client, classId)).toHaveLength(1)
  })

  it.each([undefined, false])('小野點收旗標為 %s 時，同值保留提議、改動取代提議', async flag => {
    const { client } = db()
    const { classId, hash, ...target } = await fixture()
    const [submission] = await addAgentTask(client, { classId, ...target })
    await commitOperation(client, propose(submission, 'on_time'))
    const before = await confirmationsFor(client, classId)
    const mark = status => {
      const op = setStatus(submission, status)
      if (flag !== undefined) op.payload.only_if_no_proposal = flag
      return op
    }
    await withViewRole(db(), 'ppt_web', async web => {
      const guarded = setStatus(submission, 'on_time')
      guarded.payload.only_if_no_proposal = true
      expect((await send(web, hash, classId, [guarded])).receipts)
        .toMatchObject([rejection('STALE_STATE')])
      expect(await confirmationsFor(client, classId)).toEqual(before)
      expect((await send(web, hash, classId, [mark('pending')])).receipts)
        .toMatchObject([{ ...ok, result: { noop: true } }])
      expect(await confirmationsFor(client, classId)).toEqual(before)
      expect((await send(web, hash, classId, [mark('on_time')])).receipts).toMatchObject([ok])
    })
    expect(await submissionRow(client, submission)).toMatchObject({ status: 'on_time', rev: 2 })
    expect(await confirmationsFor(client, classId)).toMatchObject([{ status: 'superseded', rev: 2 }])
  })

  it('老師可用 OP-50 撤點數並用 OP-51 回復整批點收及點數', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash } = target
    const [submission] = await addAgentTask(client, target)
    await withViewRole(db(), 'ppt_web', async web => {
      const single = adjustment(target, 8)
      expect((await send(web, hash, classId, [single])).receipts).toMatchObject([ok])
      expect((await commitOperation(web, undo(classId, single.op_id))).result.undo.target_op_id).toBe(single.op_id)
      const batch = await send(web, hash, classId, [setStatus(submission, 'on_time'), adjustment(target, 21)])
      expect(batch.receipts).toMatchObject([ok, ok])
      expect(await submissionRow(client, submission)).toMatchObject({ status: 'on_time' })
      expect((await submissionData(client, classId)).accounts[0].balance).toBe(21)
      const undone = await commitOperation(web, batchUndo(classId, batch.call_id, 2))
      expect(undone.result.items.map(item => item.outcome)).toEqual(['undone', 'undone'])
    })
    expect(await submissionRow(client, submission)).toMatchObject({ status: 'pending' })
    expect((await submissionData(client, classId)).accounts[0].balance).toBe(0)
  })

  it('並行同班同呼叫只成立一次，並行跨班同呼叫回穩定衝突', async () => {
    const { client } = db()
    const first = await addAgentClass(client)
    const second = await addAgentClass(client)
    const { hash } = await seedToken(client, [first.classId, second.classId])
    const web1 = await connectAsRole(db(), 'ppt_web')
    const web2 = await connectAsRole(db(), 'ppt_web')
    const op = adjustment(first, 3)
    const same = randomUUID()
    const other = randomUUID()
    try {
      const sameResults = await Promise.all([web1, web2].map(web => send(web, hash, first.classId, [op], same)))
      expect(sameResults.map(result => result.receipts[0].replayed).sort()).toEqual([false, true])
      const otherResults = await Promise.all([
        send(web1, hash, first.classId, [adjustment(first, 5)], other),
        send(web2, hash, second.classId, [adjustment(second, 7)], other),
      ])
      expect(otherResults.filter(result => result.code === 'CALL_ID_REUSED')).toHaveLength(1)
      expect(otherResults.find(result => result.receipts).receipts).toMatchObject([ok])
      expect((await submissionData(client, first.classId)).transactions.filter(tx => tx.op_id === op.op_id)).toHaveLength(1)
    } finally {
      await Promise.all([web1.end(), web2.end()])
    }
  })

  it('寫入先持權杖共享鎖等班級，並行撤銷與更新使用時間可結束，撤銷後無新寫入', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash, tokenId } = target
    const [holder, writer, revoker, toucher] = await Promise.all([
      db().connect(), ...Array.from({ length: 3 }, () => connectAsRole(db(), 'ppt_web')),
    ])
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT class_id FROM ppt.classes WHERE class_id = $1 FOR UPDATE', [classId])
      const writing = send(writer, hash, classId, [adjustment(target, 3)])
      writing.catch(() => {})
      await waitForLock(client, writer, holder)
      const revoking = revoker.query('UPDATE ppt_web_state.mcp_tokens SET revoked_at = now() WHERE token_id = $1', [tokenId])
      revoking.catch(() => {})
      await waitForLock(client, revoker, writer)
      const touching = toucher.query(`
        UPDATE ppt_web_state.mcp_tokens SET last_used_at = now() WHERE token_id = $1 AND revoked_at IS NULL
      `, [tokenId])
      touching.catch(() => {})
      await holder.query('COMMIT')
      const [written, revoked] = await Promise.all([writing, revoking, touching])
      expect(written.receipts).toMatchObject([ok])
      expect(revoked.rowCount).toBe(1)
      expect(await send(writer, hash, classId, [adjustment(target, 9)])).toMatchObject(retry('CLASS_FORBIDDEN'))
      expect((await submissionData(client, classId)).transactions).toHaveLength(1)
    } finally {
      await holder.query('ROLLBACK')
      await Promise.all([holder, writer, revoker, toucher].map(connection => connection.end()))
    }
  })

  it('撤回本班小野與老師的加分及點收，保留跨班與不可反撤的邊界', async () => {
    const { client } = db()
    const target = await fixture()
    const other = await fixture()
    const { classId, hash } = target
    const [submission] = await addAgentTask(client, target, -5)
    const points = adjustment(target, 12)
    const mark = setStatus(submission, 'missing')
    const teacher = adjustment(target, 1)
    const foreign = adjustment(other, 10)
    await commitOperation(client, teacher)
    await send(client, other.hash, other.classId, [foreign])
    await withViewRole(db(), 'ppt_web', async web => {
      expect((await send(web, hash, classId, [points, mark])).receipts).toMatchObject([ok, ok])
      const request = undo(classId, points.op_id)
      const { receipts } = await send(web, hash, classId, [
        request, undo(classId, mark.op_id), undo(classId, teacher.op_id), undo(classId, foreign.op_id),
        undo(classId, randomUUID()),
      ])
      expect(receipts).toMatchObject([ok, ok, {
        ...ok, result: { undo: { target_op_id: teacher.op_id } },
      }, rejection('SCOPE_FORBIDDEN'), rejection('SCOPE_FORBIDDEN')])
      const [, , , outside, absent] = receipts
      expect(outside).not.toHaveProperty('current')
      expect(absent).toEqual({ ...outside, op_id: absent.op_id })
      expect((await send(web, hash, classId, [undo(classId, request.op_id)])).receipts)
        .toMatchObject([rejection('NOT_UNDOABLE')])
      const another = adjustment(target, 2)
      await send(web, hash, classId, [another])
      await commitOperation(web, undo(classId, another.op_id))
      expect((await send(web, hash, classId, [undo(classId, another.op_id)])).receipts)
        .toMatchObject([rejection('ALREADY_UNDONE')])
    })
    expect(await submissionRow(client, submission)).toMatchObject({ status: 'pending', assignment_active: true })
    expect((await submissionData(client, classId)).accounts).toMatchObject([{ balance: 0 }])
  })

  it('小野不能撤銷仍待老師確認的暫緩批次，放行後可撤', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash } = target
    const op = agentApplyRule(target, await addManualRule(client, classId, 201))
    const { batch, approve } = await holdAgentBatch(client, classId, [op])
    const before = await confirmationsFor(client, classId)
    const members = await heldMemberRows(client, [op])
    const attempt = await withViewRole(db(), 'ppt_web', web => send(web, hash, classId, [batchUndo(classId, batch.call_id)]))
    expect(attempt.receipts).toMatchObject([rejection('NOT_UNDOABLE')])
    expect(await confirmationsFor(client, classId)).toEqual(before)
    expect(await heldMemberRows(client, [op])).toEqual(members)
    await commitOperation(client, approve())
    const result = await withViewRole(db(), 'ppt_web', web => send(web, hash, classId, [batchUndo(classId, batch.call_id)]))
    expect(result.receipts).toMatchObject([{ ...ok, result: { items: [{ target_op_id: op.op_id, outcome: 'undone' }] } }])
    expect((await submissionData(client, classId)).accounts).toMatchObject([{ balance: 0 }])
  })

  it('整批撤銷沿用成立數與原有批次，依序混送並拒絕同次呼叫目標', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash } = target
    const legacy = agentApplyRule(target, await addManualRule(client, classId, 8))
    const original = await withViewRole(db(), 'ppt_agent', agent => agentSubmitAs(agent, classId, [legacy]))
    expect(original.receipts).toMatchObject([ok])
    await withViewRole(db(), 'ppt_agent', async agent => {
      expect((await agentSubmitAs(agent, classId, [batchUndo(classId, original.call_id)])).receipts)
        .toMatchObject([rejection('FORBIDDEN_ROLE')])
    })
    await withViewRole(db(), 'ppt_web', async web => {
      expect((await send(web, hash, classId, [batchUndo(classId, original.call_id, 2)])).receipts)
        .toMatchObject([{ ...rejection('STALE_STATE'), current: { op_count: 1 } }])
      const callId = randomUUID()
      const points = adjustment(target, 10)
      const reverseBatch = batchUndo(classId, original.call_id)
      expect((await send(web, hash, classId, [
        undo(classId, points.op_id), points, undo(classId, points.op_id),
        batchUndo(classId, callId), reverseBatch,
      ], callId)).receipts).toMatchObject([
        rejection('NOT_FOUND'), ok, rejection('NOT_FOUND'), rejection('NOT_FOUND'),
        { ...ok, result: { items: [{ target_op_id: legacy.op_id, outcome: 'undone' }] } },
      ])
      expect((await send(web, hash, classId, [
        batchUndo(classId, original.call_id), undo(classId, reverseBatch.op_id),
      ])).receipts).toMatchObject([rejection('ALREADY_UNDONE'), rejection('NOT_UNDOABLE')])
    })
    expect((await submissionData(client, classId)).accounts).toMatchObject([{ balance: 10 }])
  })

  it.each(['單筆', '整批'])('小野%s撤銷撤回指派並結清提議', async mode => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash } = target
    const [submission] = await addAgentTask(client, target)
    await client.query('DELETE FROM ppt.submissions WHERE class_id = $1 AND task_id = $2',
      [classId, submission.taskId])
    const mark = setStatus(submission, 'pending', { rev: 0 })
    const points = adjustment(target, 2)
    const original = await send(client, hash, classId, [mark, points])
    expect(original.receipts).toMatchObject([ok, ok])
    await commitOperation(client, propose(submission, 'on_time'))
    const single = mode === '單筆'
    const op = single ? undo(classId, mark.op_id) : batchUndo(classId, original.call_id, 2)
    const ops = [op]
    const callId = randomUUID()
    const result = await withViewRole(db(), 'ppt_web', web => send(web, hash, classId, ops, callId))
    if (single) {
      expect(result.receipts).toMatchObject([{ ...ok, result: { undo: { target_op_id: mark.op_id } } }])
    } else {
      expect(result.receipts).toMatchObject([{ ...ok, result: { items: [
        { target_op_id: points.op_id, outcome: 'undone' },
        { target_op_id: mark.op_id, outcome: 'undone' },
      ] } }])
    }
    const { rows: [saved] } = await client.query('SELECT receipt FROM ppt.operations WHERE op_id = $1', [op.op_id])
    const [receipt] = result.receipts
    if (single) {
      const { target_type, reversal_amounts, ...storedResult } = receipt.result
      expect(target_type).toBe('submission.set_status')
      expect(reversal_amounts).toEqual([])
      expect(saved.receipt).toMatchObject({ ...receipt, result: storedResult })
    } else {
      expect(saved.receipt).toMatchObject(receipt)
    }
    const replay = await withViewRole(db(), 'ppt_web', web => send(web, hash, classId, ops, callId))
    expect(replay).toEqual({ ...result, receipts: [{ ...receipt, replayed: true }] })
    expect(await confirmationsFor(client, classId)).toMatchObject([{ status: 'superseded' }])
    expect(await submissionRow(client, submission)).toMatchObject({ assignment_active: false })
    expect((await submissionData(client, classId)).accounts).toMatchObject([{ balance: single ? 2 : 0 }])
  })


  it('老師整批撤銷仍會使撤回指派的提議失效', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash } = target
    const [submission] = await addAgentTask(client, target)
    await client.query('DELETE FROM ppt.submissions WHERE class_id = $1 AND task_id = $2', [classId, submission.taskId])
    const mark = setStatus(submission, 'pending', { rev: 0 })
    const result = await send(client, hash, classId, [mark])
    expect(result.receipts).toMatchObject([ok])
    await commitOperation(client, propose(submission, 'on_time'))
    const receipt = await commitOperation(client, batchUndo(classId, result.call_id))
    expect(receipt.result.items).toMatchObject([{ target_op_id: mark.op_id, outcome: 'undone' }])
    expect(await confirmationsFor(client, classId)).toMatchObject([{ status: 'superseded' }])
    expect(await submissionRow(client, submission)).toMatchObject({ assignment_active: false })
  })


  it('批次讀取核對雙重授權與權杖狀態，且只顯示近七天或待確認批次', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash } = target
    const classOnly = await addAgentClass(client)
    const tokenOnly = await addClass(client)
    const oneSide = await seedToken(client, [tokenOnly.classId])
    const expired = await seedToken(client, [classId])
    const revoked = await seedToken(client, [classId])
    await client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = created_at WHERE token_hash = $1', [expired.hash])
    await client.query('UPDATE ppt_web_state.mcp_tokens SET revoked_at = now() WHERE token_hash = $1', [revoked.hash])
    const old = adjustment(target, 12)
    const oldCall = await send(client, hash, classId, [old])
    const oldRule = agentApplyRule(target, await addManualRule(client, classId, 201))
    const held = await withViewRole(db(), 'ppt_agent', agent => agentSubmitAs(agent, classId, [oldRule]))
    expect(held.receipts).toMatchObject([{ status: 'held' }])
    await client.query("UPDATE ppt.agent_calls SET created_at = now() - interval '8 days' WHERE call_id IN ($1, $2)",
      [oldCall.call_id, held.call_id])
    await client.query("UPDATE ppt.operations SET committed_at = now() - interval '8 days' WHERE op_id = $1", [old.op_id])
    const recent = adjustment(target, 13)
    const current = await send(client, hash, classId, [recent])
    const sql = 'SELECT * FROM ppt_agent.mcp_get_agent_batches($1, $2, $3, $4, $5)'
    await withViewRole(db(), 'ppt_web', async web => {
      const read = (key, targetClass, time = null, after = null) => web.query(sql, [key, targetClass, time, after, 1])
      const { rows: [first] } = await read(hash, classId)
      expect(first).toEqual({
        batch_id: current.call_id, effective_at: expect.any(String), op_count: 1, undone: false, pending_held: false,
        members: [{
          op_id: recent.op_id, type: 'points.adjust', status: 'committed', code: 'OK', can_undo: true,
          student_id: target.studentId, amount: 13,
        }],
      })
      const { rows: [second] } = await read(hash, classId, first.effective_at, first.batch_id)
      expect(second).toMatchObject({
        batch_id: held.call_id, op_count: 0, pending_held: true, members: [{ op_id: oldRule.op_id, can_undo: false }],
      })
      expect((await read(hash, classId, second.effective_at, second.batch_id)).rows).toEqual([])
      for (const [key, targetClass] of [
        ['錯誤雜湊', classId], [expired.hash, classId], [revoked.hash, classId],
        [oneSide.hash, tokenOnly.classId], [hash, classOnly.classId],
      ]) {
        await expect(read(key, targetClass)).rejects.toMatchObject({ code: '42501' })
      }
    })
    for (const role of ['ppt_agent', 'ppt_backup']) {
      await withViewRole(db(), role, async reader => {
        await expect(reader.query(sql, [hash, classId, null, null, 1])).rejects.toMatchObject({ code: '42501' })
      })
    }
  })

  it('讀取舊入口拒絕的點收時，不透傳欄位裡的巢狀內容與非法狀態', async () => {
    const { client } = db()
    const target = await fixture()
    const { classId, hash } = target
    const [submission] = await addAgentTask(client, target)
    const op = setStatus(submission, 'on_time')
    op.payload.student_id = { note: '合成巢狀學生欄位記號' }
    op.payload.status = '合成非法狀態記號'
    const denied = await withViewRole(db(), 'ppt_agent', agent => agentSubmitAs(agent, classId, [op]))
    expect(denied.receipts).toMatchObject([rejection('INVALID_PAYLOAD')])
    const { rows: [{ members }] } = await withViewRole(db(), 'ppt_web', web => web.query(
      'SELECT members FROM ppt_agent.mcp_get_agent_batches($1, $2, NULL, NULL, 1)', [hash, classId],
    ))
    expect(members).toEqual([{
      op_id: op.op_id, type: op.type, status: 'rejected', code: 'INVALID_PAYLOAD', can_undo: false,
      student_id: null, task_id: submission.taskId, status_value: null,
    }])
  })
})
