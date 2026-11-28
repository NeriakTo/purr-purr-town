import { importSource, importStudent } from './import-fixtures.js'

export const effectMarkers = {
  name: '【虛構效果學生】',
  title: '【虛構效果作業】',
  reason: '【虛構效果交易理由】',
}

export function effectSource() {
  const candidate = importStudent(1, {
    name: effectMarkers.name,
    bank: {
      balance: -10,
      transactions: [
        { id: 'fixture-deduction', reason: '作業遲交', amount: -10, date: '2026-09-02' },
        { id: 'fixture-note', reason: effectMarkers.reason, amount: 0, date: '2026-09-02' },
      ],
    },
  })
  const unresolved = importStudent(2)
  const source = importSource([candidate, unresolved])
  source.data.logs = [{
    date: '2026-09-02',
    tasks: [{ id: 'fixture-task', title: effectMarkers.title, type: '作業' }],
    status: { [candidate.id]: { 'fixture-task': 'late' }, [unresolved.id]: { 'fixture-task': 'missing' } },
  }]
  source.data.settings.automation = { latePenalty: -10 }
  return source
}

export function expectedEffect(row, suggestedTransactionId) {
  return {
    class_id: row.class_id, effect_id: row.id, student_id: row.student_id,
    event: null, subject_kind: 'task', subject_key: row.task_id,
    rule_id: null, rule_rev: null, root_transaction_id: null,
    status: 'legacy_unresolved', origin: 'legacy', lineage_id: row.id,
    suggested_transaction_id: suggestedTransactionId, created_op_id: null, reversed_op_id: null,
  }
}
