import { randomUUID } from 'node:crypto'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { describe, expect, test, vi } from 'vitest'
import { applyReceiptInTransaction, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES } from '../../src/revamp/data/confirmed-data.js'
import { readProjectedRows } from '../../src/revamp/data/predicted-data.js'
import { splitSubmitBatches } from '../../src/revamp/net/batches.js'
import { projectors } from '../../src/revamp/ops/index.js'
import { decideReceipts } from '../../src/revamp/queue/receipts.js'
import { queueDecisionItem, registerSettlementObserver, writeReceipts } from '../../src/revamp/sender/sender-storage.js'
import { listOperations, openQueueDatabase, saveLocalLogin } from '../../src/revamp/storage/queue-storage.js'
import { addEventRule, addSubmission, addTask, setStatus, submissionRow } from '../db-v2/test-support/submissions.js'
import { transactionFrom } from '../db-v2/test-support/transactions.js'
import { createTestClass } from './test-support/fixtures.js'
import { envelope, sendOps, useOpsFixtures } from './test-support/ops.js'

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('工作畫面的訂正與真實操作路由', () => {
  const getFixture = useOpsFixtures()
  test('送記訂正、收訂正與撤銷，收據逐筆更新結果、點數歸屬與訂正投影，點收獨立', async () => {
    const fixture = getFixture()
    const { client, teacher } = fixture
    const { classId, studentIds: [studentId] } = await createTestClass(client, { owner: teacher, students: ['enrolled'] })
    const taskId = await addTask(client, classId)
    const target = { classId, taskId, studentId }
    await addSubmission(client, target)
    await addEventRule(client, classId, 'correction.confirmed', 7)
    const scope = { accountId: teacher.id, classId }
    const offlineTime = '2025-01-01T03:00:00.000Z'
    const options = { randomUUID, now: () => Date.parse(offlineTime) }
    const db = await openQueueDatabase({ factory: new IDBFactory() })
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    try {
      const { createCorrectionBatch, readCorrectionResults, restoreCorrectionBatch } =
        await import('../../src/revamp/correction/correction-results.js')
      const { summarizeCorrectionBatch } = await import('../../src/revamp/correction/correction-model.js')
      const { schoolworkSettlementObserver } = await import('../../src/revamp/sender/schoolwork-settlement.js')
      registerSettlementObserver(schoolworkSettlementObserver)
      await saveLocalLogin(db, { accountId: teacher.id, token: fixture.token })
      const applier = { stores: RECEIPT_APPLY_STORES, applyReceipt: applyReceiptInTransaction,
        observeSubmitSequence: observeSubmitSequenceInTransaction }
      async function flush() {
        const queue = await listOperations(db, scope)
        const { bodies: [body] } = splitSubmitBatches({ classId, operations: queue })
        expect(JSON.parse(body).ops[0].client_time).toBe(offlineTime)
        const result = await sendOps(fixture, body)
        expect(result.statusCode).toBe(200)
        const [receipt] = result.json().receipts
        expect(receipt).toMatchObject({ status: 'committed', code: 'OK' })
        const decision = decideReceipts({ endpoint: 'submit', items: queue.map(queueDecisionItem),
          single: queue.length === 1, result: { kind: 'http', status: result.statusCode, bodyText: result.body } })
        await writeReceipts(db, scope, decision, applier, options.now)
        return receipt
      }
      async function state() {
        const { rows } = await readProjectedRows(db, scope, projectors)
        return rows.find(row => row.entity === 'correction')?.value
      }
      const correction_id = randomUUID()
      const recording = await createCorrectionBatch(db, scope, [{ type: 'correction.require',
        input: { correction_id, task_id: taskId, student_id: studentId, due_on: null, note: '測試備註' } }], '測試作業1', options)
      expect(recording.kind).toBe('created')
      expect(await state()).toMatchObject({ status: 'required', due_on: null })
      await flush()
      expect(summarizeCorrectionBatch((await readCorrectionResults(db, scope))[0]).committed).toBe(1)
      const { class_id: _class, ...submission } = setStatus(target, 'on_time')
      const mark = await sendOps(fixture, envelope(classId, [submission]))
      expect(mark.json().receipts[0].status).toBe('committed')
      const { rows: [{ status }] } = await client.query('SELECT status FROM ppt.corrections WHERE correction_id = $1', [correction_id])
      expect(status).toBe('required')
      const collection = await createCorrectionBatch(db, scope,
        [{ type: 'correction.confirm', input: { correction_id } }], '測試作業1', options)
      expect(collection.kind).toBe('created')
      const confirmed = await flush()
      expect(await state()).toMatchObject({ status: 'confirmed' })
      expect((await submissionRow(client, target)).status).toBe('on_time')
      const reward = await transactionFrom(client, confirmed)
      const { rows: [dates] } = await client.query(
        "SELECT ($1::timestamptz AT TIME ZONE 'Asia/Taipei')::date::text AS effective_day, ($2::timestamptz AT TIME ZONE 'Asia/Taipei')::date::text AS committed_day",
        [reward.effective_at, confirmed.committed_at],
      )
      expect(reward).toMatchObject({ kind: 'rule_auto', amount: '7' })
      expect(reward.effective_at.toISOString()).toBe(new Date(confirmed.committed_at).toISOString())
      expect(dates.effective_day).toBe(dates.committed_day)
      expect(dates.effective_day).not.toBe('2025-01-01')
      const batch = (await readCorrectionResults(db, scope))[0]
      expect(summarizeCorrectionBatch(batch).committed).toBe(1)
      expect(await restoreCorrectionBatch(db, scope, batch.id, options)).toBe('updated')
      const undo = await flush()
      expect(await state()).toMatchObject({ status: 'required' })
      expect(await transactionFrom(client, undo)).toMatchObject({ effective_at: reward.effective_at,
        kind: 'reversal', amount: '-7', root_transaction_id: reward.transaction_id })
      expect(summarizeCorrectionBatch((await readCorrectionResults(db, scope))[0]).restored).toBe(1)
    } finally {
      registerSettlementObserver()
      vi.unstubAllGlobals()
      db.close()
    }
  })
})
