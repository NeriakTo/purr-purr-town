import { correctionRootIssue, invalidRootKinds } from './plan-ledger.js'

export async function insertTransactions(client, transactions) {
  let count = 0
  for (const row of transactions) {
    const result = await client.query(`
      INSERT INTO ppt.transactions (
        class_id, transaction_id, student_id, kind, amount, earned_delta, occurred_at, effective_at,
        reason, root_transaction_id, corrected_transaction_id, restored_from_transaction_id,
        origin, op_id, batch_id, source_path, legacy_id, transaction_type, legacy_semantics,
        voided, chain_broken, semester, rule_id, rule_rev
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24
      )
    `, [
      row.class_id, row.transaction_id, row.student_id, row.kind, row.amount, row.earned_delta,
      row.occurred_at, row.effective_at, row.reason, row.root_transaction_id,
      row.corrected_transaction_id, row.restored_from_transaction_id, row.origin, row.op_id,
      row.batch_id, row.source_path, row.legacy_id === null ? null : JSON.stringify(row.legacy_id),
      row.transaction_type, row.legacy_semantics, row.voided, row.chain_broken, row.semester,
      row.rule_id, row.rule_rev,
    ])
    count += result.rowCount
  }
  return count
}

export async function checkWrittenTransactions(client, classId) {
  const { rows } = await client.query(`
    SELECT t.transaction_id, t.root_transaction_id, t.source_path
    FROM ppt.transactions AS t
    LEFT JOIN ppt.transactions AS root ON root.class_id = t.class_id
      AND root.transaction_id = t.root_transaction_id AND root.student_id = t.student_id
    WHERE t.class_id = $1 AND t.kind = 'correction'
      AND (root.transaction_id IS NULL OR root.kind = ANY($2::text[]))
    ORDER BY t.transaction_id
  `, [classId, invalidRootKinds])
  return rows.map(correctionRootIssue)
}
