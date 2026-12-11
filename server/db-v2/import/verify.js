import { effectColumns } from './plan-effects.js'
import { planImport } from './plan.js'
import { ruleColumns, ruleVersionColumns, settingColumns } from './write-configuration.js'
import { dutyColumns, jobColumns } from './write-duty.js'
import { inventoryColumns, productColumns } from './write-shop.js'

const tableKeys = {
  classes: ['class_id'],
  class_ownership: ['class_id'],
  migration_batches: ['class_id'],
  students: ['student_id'],
  accounts: ['student_id'],
  transactions: ['transaction_id'],
  groups: ['group_key'],
  announcements: ['announcement_id'],
  seating: ['class_id'],
  comments: ['student_id', 'semester'],
  tasks: ['class_id', 'task_id'],
  submissions: ['class_id', 'task_id', 'student_id'],
  effects: ['class_id', 'effect_id'],
  rules: ['class_id', 'rule_id'],
  rule_versions: ['class_id', 'rule_id', 'rev'],
  settings_entries: ['class_id', 'key'],
  products: ['class_id', 'product_id'],
  inventory_items: ['class_id', 'item_id'],
  jobs: ['class_id', 'job_id'],
  daily_duties: ['class_id', 'duty_date'],
}

export const verifiedColumns = {
  classes: ['class_id', 'name', 'teacher', 'school_year', 'alias', 'status', 'cutover_date', 'class_seq', 'rev', 'last_op_id'],
  class_ownership: ['class_id', 'teacher_id'],
  migration_batches: [
    'class_id', 'batch_id', 'converter_version', 'importer_version', 'source_hash', 'decisions',
    'cutover_date', 'validation_errors', 'converter_notices', 'import_notices', 'import_options',
    'legacy_link_rulings', 'source_snapshot',
  ],
  students: [
    'class_id', 'student_id', 'seat_number', 'name', 'avatar', 'group_key', 'exempt_rules', 'exempt_subjects',
    'enrollment_status', 'rev', 'last_op_id',
  ],
  accounts: ['class_id', 'student_id', 'balance', 'total_earned', 'rev', 'last_op_id'],
  transactions: [
    'class_id', 'transaction_id', 'student_id', 'kind', 'amount', 'earned_delta', 'occurred_at', 'effective_at',
    'reason', 'root_transaction_id', 'corrected_transaction_id', 'restored_from_transaction_id',
    'origin', 'op_id', 'batch_id', 'source_path', 'legacy_id', 'transaction_type', 'legacy_semantics',
    'voided', 'chain_broken', 'semester', 'rule_id', 'rule_rev',
  ],
  groups: ['class_id', 'group_key', 'name', 'leader_student_id', 'rev', 'last_op_id'],
  announcements: ['class_id', 'announcement_id', 'text', 'color', 'rotation', 'removed', 'rev', 'last_op_id'],
  seating: ['class_id', 'rows', 'cols', 'view', 'seats', 'objects', 'custom_objects', 'rev', 'last_op_id'],
  comments: [
    'class_id', 'student_id', 'semester', 'observation', 'comment', 'motto', 'locked_comment', 'locked_motto',
    'generation_status', 'generation_error', 'analysis', 'model', 'suggestion', 'rev', 'last_op_id',
  ],
  tasks: [
    'class_id', 'task_id', 'title', 'task_type', 'page_text', 'subject', 'published_on', 'due_on',
    'semester', 'voided', 'rev', 'last_op_id',
  ],
  submissions: [
    'class_id', 'task_id', 'student_id', 'status', 'rev', 'basis_rev',
    'assignment_active', 'last_op_id', 'legacy_status_at_import',
  ],
  effects: effectColumns,
  rules: ruleColumns,
  rule_versions: ruleVersionColumns,
  settings_entries: settingColumns,
  products: productColumns,
  inventory_items: inventoryColumns,
  jobs: jobColumns,
  daily_duties: dutyColumns,
}

function storedRowsSql(table, keys) {
  const keyFields = keys.map(field => `'${field}', stored.${field}`).join(', ')
  return `
    SELECT '${table}' AS table_name, jsonb_build_object(${keyFields}) AS row_key, to_jsonb(stored) AS row_data
    FROM ppt.${table} AS stored WHERE stored.class_id = $1
  `
}

// All tables use the same statement snapshot. JSONB compares numbers in PostgreSQL.
const compareSql = `
  WITH actual AS (
    ${Object.entries(tableKeys).map(([table, keys]) => storedRowsSql(table, keys)).join(' UNION ALL ')}
  ), planned AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb) AS item(table_name text, row_key jsonb, row_data jsonb)
  )
  SELECT table_name, row_key,
    CASE WHEN actual.row_key IS NULL THEN 'missing' WHEN planned.row_key IS NULL THEN 'extra' END AS kind,
    ARRAY(
      SELECT field FROM jsonb_each(planned.row_data) AS entry(field, expected)
      WHERE CASE
        WHEN (table_name = 'transactions' AND field IN ('occurred_at', 'effective_at'))
          OR (table_name = 'rule_versions' AND field = 'effective_at')
          THEN (actual.row_data ->> field)::timestamptz IS DISTINCT FROM (expected #>> '{}')::timestamptz
        ELSE actual.row_data -> field IS DISTINCT FROM expected
      END
      ORDER BY field
    ) AS differing_fields
  FROM actual FULL JOIN planned USING (table_name, row_key)
  ORDER BY table_name, row_key
`

function selectFields(row, fields) {
  return Object.fromEntries(fields.map(field => [field, row[field]]))
}

function plannedRows(plan) {
  const tables = {
    classes: [plan.classRow],
    class_ownership: [plan.ownership],
    migration_batches: [{ ...plan.batch, legacy_link_rulings: null }],
    students: plan.students,
    accounts: plan.accounts,
    transactions: plan.transactions,
    groups: plan.groups,
    announcements: plan.announcements,
    seating: [plan.seating],
    comments: plan.comments,
    tasks: plan.tasks,
    submissions: plan.submissions,
    effects: plan.effects,
    rules: plan.rules,
    rule_versions: plan.rule_versions,
    settings_entries: plan.dutyJobSetting ? [...plan.settings_entries, plan.dutyJobSetting] : plan.settings_entries,
    products: plan.products,
    inventory_items: plan.inventory_items,
    jobs: plan.jobs,
    daily_duties: plan.daily_duties,
  }
  return Object.entries(tables).flatMap(([table, rows]) => rows.map(row => ({
    table_name: table,
    row_key: selectFields(row, tableKeys[table]),
    row_data: selectFields(row, verifiedColumns[table]),
  })))
}

export async function verifyImportedClass(client, converted, options) {
  const plan = planImport(converted, options)
  if (plan.errors.length) return { ok: false, reason: 'PLAN_REJECTED' }

  const { rows } = await client.query(compareSql, [plan.class_id, JSON.stringify(plannedRows(plan))])
  const checked = Object.fromEntries(Object.keys(tableKeys).map(table => [table, 0]))
  const mismatches = []
  for (const { table_name: table, row_key: key, kind, differing_fields: fields } of rows) {
    if (kind !== null) {
      mismatches.push({ table, key, field: null, kind })
      continue
    }
    checked[table] += 1
    for (const field of fields) mismatches.push({ table, key, field, kind: 'different' })
  }
  return { ok: mismatches.length === 0, checked, mismatches }
}
