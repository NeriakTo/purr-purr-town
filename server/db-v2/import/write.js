import { importResult } from './plan.js'

async function insertClass(client, row) {
  return client.query(`
    INSERT INTO ppt.classes (
      class_id, name, teacher, school_year, alias, status, cutover_date, class_seq, rev, last_op_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  `, [
    row.class_id, row.name, row.teacher, row.school_year, row.alias, row.status,
    row.cutover_date, row.class_seq, row.rev, row.last_op_id,
  ])
}

async function insertOwnership(client, row) {
  return client.query(
    'INSERT INTO ppt.class_ownership (class_id, teacher_id) VALUES ($1, $2)',
    [row.class_id, row.teacher_id],
  )
}

async function insertBatch(client, row) {
  return client.query(`
    INSERT INTO ppt.migration_batches (
      class_id, batch_id, converter_version, importer_version, source_hash,
      decisions, cutover_date, validation_errors, converter_notices, import_notices,
      import_options, source_snapshot
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
  `, [
    row.class_id, row.batch_id, row.converter_version, row.importer_version, row.source_hash,
    JSON.stringify(row.decisions), row.cutover_date, JSON.stringify(row.validation_errors),
    JSON.stringify(row.converter_notices), JSON.stringify(row.import_notices),
    JSON.stringify(row.import_options), JSON.stringify(row.source_snapshot),
  ])
}

async function insertStudents(client, students) {
  let count = 0
  for (const row of students) {
    const result = await client.query(`
      INSERT INTO ppt.students (
        class_id, student_id, seat_number, name, avatar, group_key, exempt_rules, enrollment_status, rev, last_op_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    `, [
      row.class_id, row.student_id, row.seat_number, row.name,
      row.avatar === null ? null : JSON.stringify(row.avatar), row.group_key,
      JSON.stringify(row.exempt_rules), row.enrollment_status, row.rev, row.last_op_id,
    ])
    count += result.rowCount
  }
  return count
}

async function insertAccounts(client, accounts) {
  let count = 0
  for (const row of accounts) {
    const result = await client.query(`
      INSERT INTO ppt.accounts (class_id, student_id, balance, total_earned, rev, last_op_id)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [row.class_id, row.student_id, row.balance, row.total_earned, row.rev, row.last_op_id])
    count += result.rowCount
  }
  return count
}

async function findExistingClass(client, classId) {
  const { rows } = await client.query(`
    SELECT batches.batch_id FROM ppt.classes AS classes
    LEFT JOIN ppt.migration_batches AS batches USING (class_id)
    WHERE classes.class_id = $1
  `, [classId])
  return rows[0]
}

function existingClassResult(plan, existing) {
  if (existing.batch_id === plan.batch_id) return importResult(plan, 'already_imported')
  return importResult(plan, 'rejected', [
    { code: 'CLASS_ALREADY_EXISTS', path: plan.classRow.source_path, value: plan.class_id },
  ])
}

export async function writeImport(client, plan) {
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ppt.class.create:' || $1, 0))", [plan.class_id])
    const existing = await findExistingClass(client, plan.class_id)
    if (existing) {
      await client.query('ROLLBACK')
      return existingClassResult(plan, existing)
    }

    const classes = await insertClass(client, plan.classRow)
    const ownership = await insertOwnership(client, plan.ownership)
    const batches = await insertBatch(client, plan.batch)
    const students = await insertStudents(client, plan.students)
    const accounts = await insertAccounts(client, plan.accounts)
    await client.query('COMMIT')
    return importResult(plan, 'imported', [], {
      classes: classes.rowCount,
      class_ownership: ownership.rowCount,
      migration_batches: batches.rowCount,
      students,
      accounts,
    })
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}
