import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { planImport } from './import/plan.js'
import { writeImport } from './import/write.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { ledgerSource, singleTransactionSource } from './test-support/import-ledger-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { commitOperation } from './test-support/schoolwork.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { correct, reverse, transactionFrom } from './test-support/transactions.js'
import { rejectUndoWithoutChanges } from './test-support/undo-ledger.js'
import { undo } from './test-support/undo.js'

async function storedAccount(client, classId, studentId) {
  const { rows: [row] } = await client.query(
    'SELECT to_jsonb(a) AS account FROM ppt.accounts a WHERE class_id = $1 AND student_id = $2',
    [classId, studentId],
  )
  return row.account
}

async function connectInNewYork(database) {
  const client = await connectAsRole(database, 'ppt_owner')
  await client.query("SET TIME ZONE 'America/New_York'")
  return client
}

describeDatabase('匯入點數帳本', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importLedger() {
    const converted = convertForImport(ledgerSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    return { rows: converted.rows, classId: result.class_id }
  }

  it('逐欄寫入歷史交易及期初調整，帳戶等於轉換值及 SQL 加總', async () => {
    const converted = convertForImport(ledgerSource())
    expect(converted.report.ready_for_import).toBe(true)
    const plan = planImport(converted, importOptions)
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    expect(result.counts.transactions).toBe(converted.rows.transactions.length)

    const { rows } = await owner.query(`
      SELECT to_jsonb(t) AS transaction, occurred_at, effective_at, legacy_id IS NULL AS legacy_id_is_null
      FROM ppt.transactions t WHERE class_id = $1 ORDER BY source_path
    `, [result.class_id])
    const actual = rows.map(row => ({
      ...row.transaction, occurred_at: row.occurred_at.toISOString(),
      effective_at: row.effective_at?.toISOString() ?? null,
    }))
    expect(new Map(actual.map(row => [row.transaction_id, row])))
      .toEqual(new Map(plan.transactions.map(row => [row.transaction_id, row])))

    for (const account of converted.rows.accounts) {
      const actualAccount = await storedAccount(owner, result.class_id, account.student_id)
      const { rows: [totals] } = await owner.query(`
        SELECT to_jsonb(coalesce(sum(amount), 0)) AS balance, to_jsonb(coalesce(sum(earned_delta), 0)) AS total_earned
        FROM ppt.transactions WHERE class_id = $1 AND student_id = $2
      `, [result.class_id, account.student_id])
      expect(actualAccount).toEqual({
        class_id: result.class_id, student_id: account.student_id,
        balance: account.balance, total_earned: account.total_earned, rev: 1, last_op_id: null,
      })
      expect(totals).toEqual({ balance: account.balance, total_earned: account.total_earned })
    }
    const [, withoutBank] = converted.rows.students
    expect(await storedAccount(owner, result.class_id, withoutBank.id)).toMatchObject({ balance: 0, total_earned: 0 })
    expect(rows.filter(row => row.transaction.student_id === withoutBank.id)).toEqual([])

    const adjustments = rows.filter(row => row.transaction.kind === 'migration_opening_adjustment')
    expect(adjustments).toHaveLength(1)
    const [adjustment] = adjustments
    expect(adjustment.transaction).toMatchObject({
      reason: '轉換期初調整', transaction_type: 'opening_adjustment',
      effective_at: null, semester: null, legacy_id: null, source_path: expect.stringMatching(/\/bank$/),
    })
    expect(adjustment.legacy_id_is_null).toBe(true)
  })

  it.each([
    ['省略理由', {}, '', 'TRANSACTION_REASON_MISSING'],
    ['理由有 101 字', { reason: '測'.repeat(101) }, '測'.repeat(101), 'TRANSACTION_REASON_TOO_LONG'],
  ])('%s 時照寫交易並保存提示', async (_name, fields, expectedReason, code) => {
    const converted = convertForImport(singleTransactionSource(fields))
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    const [transaction] = converted.rows.transactions
    const path = transaction.source_path + '/reason'
    const notice = result.notices.find(item => item.code === code && item.path === path)
    expect(notice).toBeDefined()
    const { rows } = await owner.query(`
      SELECT t.reason, b.import_notices FROM ppt.transactions t
      JOIN ppt.migration_batches b USING (class_id)
      WHERE t.class_id = $1 AND t.transaction_id = $2
    `, [result.class_id, transaction.id])
    expect(rows).toEqual([{ reason: expectedReason, import_notices: expect.arrayContaining([notice]) }])
  })
  it.each([
    ['2026-03-01', '2026-02-28T16:00:00.000Z'],
    ['2026-07-31T20:00:00', '2026-07-31T12:00:00.000Z', '114-2'],
    ['2026-03-01T10:00:00Z', '2026-03-01T10:00:00.000Z'],
    ['2026-03-01T10:00:00+09:00', '2026-03-01T01:00:00.000Z'],
  ])('紐約連線匯入 %s 時保留交易瞬間與學期', async (date, instant, semester) => {
    const client = await connectInNewYork(database())
    const converted = convertForImport(singleTransactionSource({ date, reason: '【虛構理由】' }))
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result.status).toBe('imported')
    const [transaction] = converted.rows.transactions
    const { rows: [stored] } = await client.query(`
      SELECT occurred_at, semester FROM ppt.transactions WHERE class_id = $1 AND transaction_id = $2
    `, [result.class_id, transaction.id])
    expect(stored.occurred_at.toISOString()).toBe(instant)
    expect(stored.semester).toBe(semester ?? transaction.semester)
  })

  it('紐約連線保留期初調整瞬間及更正的根交易歸屬時間', async () => {
    const client = await connectInNewYork(database())
    const converted = convertForImport(ledgerSource())
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result.status).toBe('imported')
    const { rows } = await client.query(`
      SELECT transaction_id, kind, root_transaction_id, occurred_at, effective_at
      FROM ppt.transactions WHERE class_id = $1
    `, [result.class_id])
    const opening = rows.find(row => row.kind === 'migration_opening_adjustment')
    expect(opening.occurred_at.toISOString()).toBe('2026-11-14T16:00:00.000Z')
    const correction = rows.find(row => row.kind === 'correction')
    const root = rows.find(row => row.transaction_id === correction.root_transaction_id)
    expect(correction.effective_at.toISOString()).toBe(root.occurred_at.toISOString())
    expect(correction.effective_at.toISOString()).not.toBe(correction.occurred_at.toISOString())
  })

  it.each(['轉換結果', '寫入計畫'])('拒絕 %s 的多層更正並保留整班零列', async (stage) => {
    const converted = convertForImport(ledgerSource())
    const plan = planImport(converted, importOptions)
    expect(plan.errors).toEqual([])
    const fromConversion = stage === '轉換結果'
    const input = fromConversion ? structuredClone(converted) : plan
    const [earlier, later] = (fromConversion ? input.rows.transactions : input.transactions)
      .filter(row => row.kind === 'correction')
    later.root_transaction_id = earlier.id ?? earlier.transaction_id
    const result = fromConversion
      ? await importConvertedClass(owner, input, importOptions)
      : await writeImport(owner, input)
    expect(result).toMatchObject({
      status: 'rejected',
      counts: {},
      errors: [{
        code: 'CORRECTION_ROOT_INVALID',
        path: later.source_path,
        value: { transaction_id: later.id ?? later.transaction_id, root_transaction_id: later.root_transaction_id },
      }],
    })
    await expectNoClassRows(owner, plan.class_id)
  })

  it.each([
    ['寫入時的種類限制', 'kind', 'invalid-test-kind', '23514'],
    ['提交時的交易外鍵', 'restored_from_transaction_id', '0'.repeat(64), '23503'],
  ])('%s失敗時拋出原 SQLSTATE 並退回整班', async (_name, key, value, code) => {
    const plan = planImport(convertForImport(ledgerSource()), importOptions)
    expect(plan.errors).toEqual([])
    plan.transactions.at(-1)[key] = value
    await expect(writeImport(owner, plan)).rejects.toMatchObject({ code })
    await expectNoClassRows(owner, plan.class_id)
  })

  it('有交易的帳戶加總不符時退回整班', async () => {
    const plan = planImport(convertForImport(ledgerSource()), importOptions)
    expect(plan.errors).toEqual([])
    const [account] = plan.accounts
    account.balance += 1
    const result = await writeImport(owner, plan)
    expect(result).toMatchObject({
      status: 'rejected',
      counts: {},
      errors: [{
        code: 'ACCOUNT_TOTAL_MISMATCH', value: account.student_id,
        path: plan.students.find(row => row.student_id === account.student_id).source_path + '/bank',
      }],
    })
    await expectNoClassRows(owner, plan.class_id)
  })

  it('OP-27 以最後一筆更正沖回整條匯入鏈，並更新帳戶', async () => {
    const { rows, classId } = await importLedger()
    const [root] = rows.transactions
    const corrections = rows.transactions.filter(row => row.kind === 'correction')
    const effective = [root, ...corrections].reduce((total, row) => total + row.amount, 0)
    const earned = [root, ...corrections].reduce((total, row) => total + row.earned_delta, 0)
    const before = rows.accounts.find(row => row.student_id === root.student_id)
    const receipt = await commitOperation(owner, reverse(classId, corrections.at(-1).id, effective))
    expect(await transactionFrom(owner, receipt)).toMatchObject({
      kind: 'reversal', root_transaction_id: root.id,
      amount: String(-effective), earned_delta: String(-earned),
    })
    expect(await storedAccount(owner, classId, root.student_id)).toEqual({
      class_id: classId, student_id: root.student_id,
      balance: before.balance - effective, total_earned: before.total_earned - earned,
      rev: 2, last_op_id: receipt.op_id,
    })
  })

  it.each([
    ['OP-26', (classId, row) => correct(classId, row.id, row.amount, row.amount + 1)],
    ['OP-27', (classId, row) => reverse(classId, row.id, row.amount)],
  ])('%s 拒絕處理期初調整並保留班級快照', async (_name, buildOperation) => {
    const { rows, classId } = await importLedger()
    const opening = rows.transactions.find(row => row.kind === 'migration_opening_adjustment')
    await rejectUndoWithoutChanges(owner, buildOperation(classId, opening), 'TX_NOT_REVERSIBLE')
  })

  it.each([
    ['交易', rows => rows.transactions[0].id],
    ['批次', rows => rows.migration_batches[0].id],
  ])('OP-50 無法用匯入%s編號撤銷並保留班級快照', async (_name, targetId) => {
    const { rows, classId } = await importLedger()
    const operations = await owner.query('SELECT op_id FROM ppt.operations WHERE class_id = $1', [classId])
    expect(operations.rows).toEqual([])
    await rejectUndoWithoutChanges(owner, undo(classId, targetId(rows)), 'NOT_FOUND')
  })
})
