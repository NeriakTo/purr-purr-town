import { duplicateSeatIssue, importResult } from './plan.js'
import { checkWrittenRules, insertConfiguration } from './write-configuration.js'
import { insertDuty } from './write-duty.js'
import { checkWrittenTransactions, insertTransactions } from './write-ledger.js'
import { checkWrittenEffects, insertEffects, insertSubmissions, insertTasks } from './write-schoolwork.js'
import { insertShop } from './write-shop.js'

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

async function insertGroups(client, groups) {
  let count = 0
  for (const row of groups) {
    const result = await client.query(`
      INSERT INTO ppt.groups (class_id, group_key, name, leader_student_id, rev, last_op_id)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [row.class_id, row.group_key, row.name, row.leader_student_id, row.rev, row.last_op_id])
    count += result.rowCount
  }
  return count
}

async function insertAnnouncements(client, announcements) {
  let count = 0
  for (const row of announcements) {
    const result = await client.query(`
      INSERT INTO ppt.announcements (class_id, announcement_id, text, color, rotation, removed, rev, last_op_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [
      row.class_id, row.announcement_id, row.text, row.color, row.rotation, row.removed, row.rev, row.last_op_id,
    ])
    count += result.rowCount
  }
  return count
}

async function insertSeating(client, row) {
  return client.query(`
    INSERT INTO ppt.seating (class_id, rows, cols, view, seats, objects, custom_objects, rev, last_op_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  `, [
    row.class_id, row.rows, row.cols, row.view, JSON.stringify(row.seats),
    JSON.stringify(row.objects), JSON.stringify(row.custom_objects), row.rev, row.last_op_id,
  ])
}

async function insertComments(client, comments) {
  let count = 0
  for (const row of comments) {
    const result = await client.query(`
      INSERT INTO ppt.comments (
        class_id, student_id, semester, observation, comment, motto, locked_comment, locked_motto,
        generation_status, generation_error, analysis, model, suggestion, rev, last_op_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
    `, [
      row.class_id, row.student_id, row.semester, row.observation, row.comment, row.motto,
      JSON.stringify(row.locked_comment), JSON.stringify(row.locked_motto),
      row.generation_status, row.generation_error, row.analysis, row.model,
      row.suggestion, row.rev, row.last_op_id,
    ])
    count += result.rowCount
  }
  return count
}

async function findExistingClass(client, classId) {
  const { rows } = await client.query(`
    SELECT batches.batch_id, batches.importer_version FROM ppt.classes AS classes
    LEFT JOIN ppt.migration_batches AS batches USING (class_id)
    WHERE classes.class_id = $1
  `, [classId])
  return rows[0]
}

function existingClassResult(plan, existing) {
  if (existing.batch_id !== null && existing.importer_version !== plan.batch.importer_version) {
    return importResult(plan, 'rejected', [
      { code: 'IMPORTER_VERSION_CONFLICT', path: plan.classRow.source_path, value: existing.importer_version },
    ])
  }
  if (existing.batch_id === plan.batch_id) return importResult(plan, 'already_imported')
  return importResult(plan, 'rejected', [
    { code: 'CLASS_ALREADY_EXISTS', path: plan.classRow.source_path, value: plan.class_id },
  ])
}

async function findDuplicateSeats(client, classId) {
  const { rows } = await client.query(`
    SELECT seat_number, array_agg(student_id) AS student_ids
    FROM ppt.students
    WHERE class_id = $1 AND seat_number IS NOT NULL
      AND enrollment_status IN ('enrolled', 'home_study')
    GROUP BY seat_number HAVING count(*) > 1
    ORDER BY seat_number
  `, [classId])
  return rows
}

async function findAccountMismatches(client, classId) {
  const { rows } = await client.query(`
    WITH totals AS (
      SELECT class_id, student_id, sum(amount) AS balance, sum(earned_delta) AS earned
      FROM ppt.transactions WHERE class_id = $1
      GROUP BY class_id, student_id
    )
    SELECT s.student_id FROM ppt.students AS s
    LEFT JOIN ppt.accounts AS a USING (class_id, student_id)
    LEFT JOIN totals AS t USING (class_id, student_id)
    WHERE s.class_id = $1
      AND (a.balance IS DISTINCT FROM coalesce(t.balance, 0)
        OR a.total_earned IS DISTINCT FROM coalesce(t.earned, 0))
    ORDER BY s.student_id
  `, [classId])
  return rows
}

async function checkWrittenClass(client, plan) {
  const duplicateSeats = await findDuplicateSeats(client, plan.class_id)
  const mismatches = await findAccountMismatches(client, plan.class_id)
  if (!duplicateSeats.length && !mismatches.length) return []

  const paths = new Map(plan.students.map(row => [row.student_id, row.source_path]))
  return [
    ...duplicateSeats.map(({ seat_number, student_ids }) =>
      duplicateSeatIssue(seat_number, student_ids.map(id => paths.get(id)).sort())),
    ...mismatches.map(({ student_id }) => ({
      code: 'ACCOUNT_TOTAL_MISMATCH',
      path: paths.get(student_id) + '/bank',
      value: student_id,
    })),
  ]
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
    const transactions = await insertTransactions(client, plan.transactions)
    const groups = await insertGroups(client, plan.groups)
    const announcements = await insertAnnouncements(client, plan.announcements)
    const seating = await insertSeating(client, plan.seating)
    const comments = await insertComments(client, plan.comments)
    const tasks = await insertTasks(client, plan.tasks)
    const submissions = await insertSubmissions(client, plan.submissions)
    const effects = await insertEffects(client, plan.effects)
    const configuration = await insertConfiguration(client, plan)
    const shop = await insertShop(client, plan)
    const { jobs, daily_duties, settings_entries: dutySettings } = await insertDuty(client, plan)
    const errors = await checkWrittenClass(client, plan)
    errors.push(...await checkWrittenTransactions(client, plan.class_id))
    errors.push(...await checkWrittenEffects(client, plan))
    errors.push(...await checkWrittenRules(client, plan))
    if (errors.length) {
      await client.query('ROLLBACK')
      return importResult(plan, 'rejected', errors)
    }

    await client.query('COMMIT')
    return importResult(plan, 'imported', [], {
      classes: classes.rowCount,
      class_ownership: ownership.rowCount,
      migration_batches: batches.rowCount,
      students,
      accounts,
      transactions,
      groups,
      announcements,
      seating: seating.rowCount,
      comments,
      tasks,
      submissions,
      effects,
      ...configuration,
      ...shop,
      jobs,
      daily_duties,
      settings_entries: configuration.settings_entries + dutySettings,
    })
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}
