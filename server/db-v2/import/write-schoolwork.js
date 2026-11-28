const batchSize = 500

async function insertRows(client, table, columns, rows) {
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
