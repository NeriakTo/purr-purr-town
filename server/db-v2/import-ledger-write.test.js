import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { planImport } from './import/plan.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { ledgerSource, singleTransactionSource } from './test-support/import-ledger-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

async function storedAccount(client, classId, studentId) {
  const { rows: [row] } = await client.query(
    'SELECT to_jsonb(a) AS account FROM ppt.accounts a WHERE class_id = $1 AND student_id = $2',
    [classId, studentId],
  )
  return row.account
}

describeDatabase('匯入點數帳本', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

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
})
