import { expect, it } from 'vitest'
import { taipeiTimestamp } from '../migration/decisions.js'
import { planImport } from './import/plan.js'
import { verifiedColumns } from './import/verify.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { ledgerSource } from './test-support/import-ledger-fixtures.js'

it('逐欄對照帳戶與交易，保留原始轉換結果及更正的真正根', () => {
  const converted = convertForImport(ledgerSource())
  const original = structuredClone(converted)
  const plan = planImport(converted, importOptions)
  expect(plan.errors).toEqual([])
  expect(plan.accounts).toEqual(converted.rows.accounts.map(row => ({
    class_id: row.class_id,
    student_id: row.student_id,
    balance: row.balance,
    total_earned: row.total_earned,
    rev: 1,
    last_op_id: null,
  })))
  expect(plan.transactions).toHaveLength(converted.rows.transactions.length)
  for (const [index, row] of converted.rows.transactions.entries()) {
    const transaction = plan.transactions[index]
    expect(Object.keys(transaction).sort()).toEqual([...verifiedColumns.transactions].sort())
    expect(transaction).toEqual({
      class_id: row.class_id,
      transaction_id: row.id,
      student_id: row.student_id,
      kind: row.kind,
      amount: row.amount,
      earned_delta: row.earned_delta,
      occurred_at: new Date(taipeiTimestamp(row.occurred_at)).toISOString(),
      effective_at: row.effective_at === null ? null : new Date(taipeiTimestamp(row.effective_at)).toISOString(),
      reason: row.reason,
      root_transaction_id: row.root_transaction_id,
      corrected_transaction_id: row.corrected_transaction_id,
      restored_from_transaction_id: null,
      origin: 'migration',
      op_id: null,
      batch_id: row.batch_id,
      source_path: row.source_path,
      legacy_id: row.legacy_id,
      transaction_type: row.transaction_type,
      legacy_semantics: row.legacy_semantics,
      voided: row.voided,
      chain_broken: row.chain_broken,
      semester: row.semester,
      rule_id: null,
      rule_rev: null,
    })
  }
  const [root] = plan.transactions
  const corrections = plan.transactions.filter(row => row.kind === 'correction')
  expect(root.transaction_id).toHaveLength(64)
  expect(corrections.map(row => row.root_transaction_id)).toEqual([root.transaction_id, root.transaction_id])
  expect(corrections.map(row => row.corrected_transaction_id)).toEqual([root.transaction_id, corrections[0].transaction_id])
  expect(converted).toEqual(original)
})

it('拒絕根指向另一筆更正的轉換結果', () => {
  const converted = structuredClone(convertForImport(ledgerSource()))
  const [earlier, later] = converted.rows.transactions.filter(row => row.kind === 'correction')
  later.root_transaction_id = earlier.id

  expect(planImport(converted, importOptions).errors).toEqual([{
    code: 'CORRECTION_ROOT_INVALID',
    path: later.source_path,
    value: { transaction_id: later.id, root_transaction_id: earlier.id },
  }])
})
