import { effectColumns } from './plan-effects.js'

const batchSize = 500

export async function insertRows(client, table, columns, rows) {
  const fields = columns.join(', ')
  const sql = `
    INSERT INTO ppt.${table} (${fields})
    SELECT ${fields} FROM jsonb_populate_recordset(NULL::ppt.${table}, $1::jsonb)
  `
  let count = 0
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const { rowCount } = await client.query(sql, [JSON.stringify(rows.slice(offset, offset + batchSize))])
    count += rowCount
  }
  return count
}

export function insertTasks(client, rows) {
  return insertRows(client, 'tasks', [
    'class_id', 'task_id', 'title', 'task_type', 'page_text', 'published_on', 'due_on',
    'semester', 'voided', 'rev', 'last_op_id',
  ], rows)
}

export function insertSubmissions(client, rows) {
  return insertRows(client, 'submissions', [
    'class_id', 'task_id', 'student_id', 'status', 'rev', 'basis_rev',
    'assignment_active', 'last_op_id', 'legacy_status_at_import',
  ], rows)
}

export function insertEffects(client, rows) {
  return insertRows(client, 'effects', effectColumns, rows)
}

export async function checkWrittenEffects(client, plan) {
  const { rows: [actual] } = await client.query(`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE status = 'legacy_unresolved')::int AS unresolved,
      count(*) FILTER (WHERE status = 'active')::int AS active
    FROM ppt.effects WHERE class_id = $1
  `, [plan.class_id])
  const expected = plan.effects.length
  if (actual.total === expected && actual.unresolved === expected && actual.active === 0) return []
  return [{
    code: 'WRITTEN_EFFECTS_MISMATCH', path: plan.classRow.source_path, value: { expected, ...actual },
  }]
}
