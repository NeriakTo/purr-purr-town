import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { retireStudentProposals } from './retire-student-proposals.js'
import { confirm, confirmationsFor, propose, submissionData } from './test-support/confirmations.js'
import { addClass, cancel, operationCount, submit, teacher } from './test-support/operations.js'
import { commitOperation } from './test-support/schoolwork.js'
import { assignTask, balanceOf, saveEventRule } from './test-support/submission-flow.js'
import { setStatus, submissionRow } from './test-support/submissions.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('學生直記與舊測試提議換版', () => {
  const database = useTestDatabase()

  test('試跑、正式結清、晚到重掃與重跑皆保留原操作、已落帳、小野和隔壁班', async () => {
    const { client } = database()
    const target = await assignTask(client, await addClass(client))
    const { classId } = target
    await saveEventRule(client, classId, 'submission.missing', -20)
    const posted = await commitOperation(client, propose(target, 'missing'))
    const established = await commitOperation(client, confirm(classId, posted.op_id))
    const waitingTarget = await assignTask(client, target)
    const waitingOp = propose(waitingTarget, 'late')
    await commitOperation(client, waitingOp)
    const abandoned = propose(await assignTask(client, target), 'missing')
    expect(await cancel(client, classId, abandoned.op_id)).toMatchObject({ status: 'cancelled' })
    const other = await assignTask(client, await addClass(client))
    const otherOp = await commitOperation(client, propose(other, 'missing'))
    const heldId = 'd'.repeat(64)
    await client.query(`
      WITH held AS (
        INSERT INTO ppt.operations (op_id, class_id, actor_kind, actor_id, content_hash, status, recorded_at)
        VALUES ($1, $2, 'agent', 'agent-fixture', sha256(''::bytea), 'held', clock_timestamp()) RETURNING op_id
      )
      INSERT INTO ppt.confirmations (class_id, confirmation_id, kind, created_op_id, created_at, last_op_id)
      SELECT $2, $3, 'agent_held', op_id, clock_timestamp(), op_id FROM held
    `, [randomUUID(), classId, heldId])
    const before = await submissionData(client, classId)
    const count = await operationCount(client)
    const options = { classId, teacherId: teacher.id }
    await expect(retireStudentProposals(client, { ...options, teacherId: '其他帳號', apply: true }))
      .rejects.toThrow('教師帳號無權')
    const rehearsal = await retireStudentProposals(client, options)
    expect(rehearsal).toMatchObject({ applied: false, pending: 1, before: {
      'leader_proposal/confirmed': 1, 'leader_proposal/pending': 1, 'agent_held/pending': 1,
    } })
    expect(await operationCount(client)).toBe(count)

    const { decisions, after } = await retireStudentProposals(client, { ...options, apply: true })
    expect(after).toEqual({ 'leader_proposal/confirmed': 1, 'leader_proposal/rejected': 1, 'agent_held/pending': 1 })
    expect(decisions[0]).toMatchObject({
      operation: rehearsal.plan[0].operation,
      original: { confirmation_id: waitingOp.op_id, created_op_id: waitingOp.op_id, proposed_status: 'late' },
      receipt: { status: 'committed', result: { transactions: [] } },
    })
    expect(await submit(client, waitingOp)).toMatchObject({ status: 'committed', replayed: true, op_id: waitingOp.op_id })
    expect(await cancel(client, classId, established.op_id)).toMatchObject({ status: 'committed', op_id: established.op_id })
    expect(await submissionData(client, classId)).toEqual(before)
    expect(await balanceOf(client, target)).toBe(-20)
    expect(await confirmationsFor(client, other.classId)).toMatchObject([{ confirmation_id: otherOp.op_id, status: 'pending' }])
    expect(await retireStudentProposals(client, { ...options, apply: true }))
      .toMatchObject({ before: after, after, pending: 0, decisions: [] })
    const late = await commitOperation(client, propose(waitingTarget, 'missing'))
    expect(await retireStudentProposals(client, { ...options, apply: true })).toMatchObject({
      decisions: [{ original: { confirmation_id: late.op_id, proposed_status: 'missing' } }],
    })
    expect(await submissionData(client, classId)).toEqual(before)
    expect(await operationCount(client)).toBe(count + 3)
  })

  test('學生與老師的 OP-14 序列共用版本、扣分、獎勵、沖回及可重播收據', async () => {
    const { client } = database()
    const results = []
    for (const actor of ['學生', '老師']) {
      const target = await assignTask(client, await addClass(client))
      await saveEventRule(client, target.classId, 'submission.missing', -20)
      await saveEventRule(client, target.classId, 'submission.late', -5)
      await saveEventRule(client, target.classId, 'daily_quest.complete', 7)
      const steps = []
      let previous
      for (const status of ['missing', 'missing', 'on_time', 'late', 'pending']) {
        const expectVersion = actor === '學生' && previous ? { after_op: previous.op.op_id } : { rev: previous?.row.rev ?? 1 }
        const op = setStatus(target, status, expectVersion)
        const receipt = await commitOperation(client, op)
        const row = await submissionRow(client, target)
        const balance = await balanceOf(client, target)
        const amounts = (items, field) => items.map(effect => [effect.event, effect[field]])
        steps.push({ status: row.status, rev: row.rev, balance, noop: receipt.result.noop,
          added: amounts(receipt.result.effects_added, 'amount'),
          reversed: amounts(receipt.result.effects_reversed, 'effective_amount'),
          transactions: receipt.result.transactions.length })
        if (previous) expect(await submit(client, previous.op)).toMatchObject({ status: 'committed', replayed: true })
        expect(await balanceOf(client, target)).toBe(balance)
        expect(await confirmationsFor(client, target.classId)).toEqual([])
        previous = { op, row }
      }
      results.push(steps)
    }
    expect(results[0]).toEqual(results[1])
    expect(results[0].map(({ balance, rev, noop }) => [balance, rev, noop])).toEqual([
      [-20, 2, false], [-20, 2, true], [7, 3, false], [-5, 4, false], [0, 5, false],
    ])
  })
})
