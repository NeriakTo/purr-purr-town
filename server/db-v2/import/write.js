import { importResult } from './plan.js'

async function insertClass(client, row) {
  return client.query(
    'INSERT INTO ppt.classes (class_id, status) VALUES ($1, $2)',
    [row.class_id, row.status],
  )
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

export async function writeImport(client, plan) {
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ppt.class.create:' || $1, 0))", [plan.class_id])
    const classes = await insertClass(client, plan.classRow)
    const ownership = await insertOwnership(client, plan.ownership)
    const batches = await insertBatch(client, plan.batch)
    await client.query('COMMIT')
    return importResult(plan, 'imported', [], {
      classes: classes.rowCount,
      class_ownership: ownership.rowCount,
      migration_batches: batches.rowCount,
    })
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}
