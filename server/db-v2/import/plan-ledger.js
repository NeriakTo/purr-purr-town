import { taipeiTimestamp } from '../../migration/decisions.js'

function mapTimestamp(value, path, errors) {
  const timestamp = taipeiTimestamp(value)
  if (timestamp === null) {
    errors.push({ code: 'INVALID_TRANSACTION_TIMESTAMP', path, value })
    return null
  }
  return new Date(timestamp).toISOString()
}

function mapReason(reason, path, notices) {
  if (reason === null) {
    notices.push({ code: 'TRANSACTION_REASON_MISSING', path, value: null })
    return ''
  }
  const length = [...reason].length
  if (length > 100) notices.push({ code: 'TRANSACTION_REASON_TOO_LONG', path, value: length })
  return reason
}

function mapTransaction(row, errors, notices) {
  const path = row.source_path
  return {
    class_id: row.class_id,
    transaction_id: row.id,
    student_id: row.student_id,
    kind: row.kind,
    amount: row.amount,
    earned_delta: row.earned_delta,
    occurred_at: mapTimestamp(row.occurred_at, path + '/date', errors),
    effective_at: row.effective_at === null ? null : mapTimestamp(row.effective_at, path + '/date', errors),
    reason: mapReason(row.reason, path + '/reason', notices),
    root_transaction_id: row.root_transaction_id,
    corrected_transaction_id: row.corrected_transaction_id,
    restored_from_transaction_id: null,
    origin: 'migration',
    op_id: null,
    batch_id: row.batch_id,
    source_path: path,
    legacy_id: row.legacy_id,
    transaction_type: row.transaction_type,
    legacy_semantics: row.legacy_semantics,
    voided: row.voided,
    chain_broken: row.chain_broken,
    semester: row.semester,
    rule_id: null,
    rule_rev: null,
  }
}

export function mapTransactions(rows, errors, notices) {
  return rows.map(row => mapTransaction(row, errors, notices))
}
