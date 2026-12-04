// 先算同班可選的根交易，讓每筆效果共用更正與沖回的加總。
const candidateTransactionsSql = `
  candidate_transactions AS MATERIALIZED (
    SELECT tx.student_id, tx.transaction_id, tx.reason, tx.effective_at,
           (tx.effective_at AT TIME ZONE 'Asia/Taipei')::date AS effective_day,
           tx.amount + coalesce(children.amount, 0) AS effective_amount
    FROM ppt.transactions AS tx
    LEFT JOIN (
      SELECT student_id, root_transaction_id, sum(amount) AS amount
      FROM ppt.transactions
      WHERE class_id = $1 AND kind IN ('correction', 'reversal') AND root_transaction_id IS NOT NULL
      GROUP BY student_id, root_transaction_id
    ) AS children ON children.student_id = tx.student_id AND children.root_transaction_id = tx.transaction_id
    WHERE tx.class_id = $1 AND tx.root_transaction_id IS NULL
      AND tx.kind = 'legacy_general' AND tx.origin = 'migration' AND tx.effective_at IS NOT NULL
      AND tx.amount + coalesce(children.amount, 0) < 0
      AND NOT EXISTS (
        SELECT 1 FROM ppt.effects AS linked
        WHERE linked.class_id = $1 AND linked.root_transaction_id = tx.transaction_id
      )
  )
`

const candidateSql = `
  SELECT jsonb_agg(
    jsonb_build_object(
      'transaction_id', tx.transaction_id, 'effective_amount', tx.effective_amount,
      'reason', tx.reason, 'effective_at', tx.effective_at,
      'default_listed', tx.reason IN ('作業遲交', '作業缺交'),
      'suggested', tx.transaction_id IS NOT DISTINCT FROM effect.suggested_transaction_id
    )
    ORDER BY (tx.transaction_id IS NOT DISTINCT FROM effect.suggested_transaction_id) DESC,
             tx.effective_at, tx.transaction_id COLLATE "C"
  ) AS items
  FROM candidate_transactions AS tx
  WHERE tx.student_id = effect.student_id AND tx.effective_day >= task.published_on
    AND effect.status = 'legacy_unresolved'
`

const changedEffectsSql = `
  changed_submissions AS (
    SELECT task_id, student_id
    FROM jsonb_to_recordset($2::jsonb) AS entry(task_id text, student_id text)
  ), affected_students AS (
    SELECT student_id FROM changed_submissions
    UNION SELECT unnest($3::text[])
    UNION
    SELECT changed.student_id
    FROM ppt.effects AS changed
    JOIN ppt.operations AS op ON op.class_id = changed.class_id
      AND op.op_id IN (changed.created_op_id, changed.reversed_op_id)
    WHERE changed.class_id = $1 AND op.class_seq > $4
  ),
`

const incrementalFilter = `
  (EXISTS (
    SELECT 1 FROM changed_submissions AS submission
    WHERE submission.task_id = effect.subject_key AND submission.student_id = effect.student_id
  ) OR (
    effect.status = 'legacy_unresolved' AND effect.student_id IN (SELECT student_id FROM affected_students)
  ))
`

export async function queryLegacyEffects(client, classId, { sinceSeq, rows, transactions }) {
  const full = sinceSeq === undefined
  const params = full ? [classId] : [
    classId,
    JSON.stringify(rows.filter(row => row.entity === 'submission').map(row => row.key)),
    transactions.map(row => row.student_id),
    sinceSeq,
  ]
  const { rows: effects } = await client.query(`
    WITH ${full ? '' : changedEffectsSql} ${candidateTransactionsSql}
    SELECT effect.effect_id, effect.student_id, effect.subject_key AS task_id,
           effect.status, effect.suggested_transaction_id, coalesce(candidates.items, '[]'::jsonb) AS candidates
    FROM ppt.effects AS effect
    JOIN ppt.tasks AS task ON task.class_id = effect.class_id AND task.task_id = effect.subject_key
    CROSS JOIN LATERAL (${candidateSql}) AS candidates
    WHERE effect.class_id = $1 AND effect.origin = 'legacy' AND effect.subject_kind = 'task'
      AND ${full ? "effect.status = 'legacy_unresolved'" : incrementalFilter}
    ORDER BY effect.effect_id COLLATE "C"
  `, params)
  return effects
}
