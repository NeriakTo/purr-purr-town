import { CONVERTER_VERSION } from '../../migration/convert.js'

export const IMPORTER_VERSION = 'v2-import-r1'

function issue(code, path, value = null) {
  return { code, path, value }
}

function hasLength(value, min, max) {
  if (typeof value !== 'string') return false
  const length = [...value].length
  return length >= min && length <= max
}

function validateOptions({ teacherId, classStatus, schoolYear, alias }, errors) {
  if (typeof teacherId !== 'string' || teacherId.length === 0) {
    errors.push(issue('INVALID_TEACHER_ID', '/options/teacherId', teacherId))
  }
  if (!['active', 'archived'].includes(classStatus)) {
    errors.push(issue('INVALID_CLASS_STATUS', '/options/classStatus', classStatus))
  }
  if (schoolYear != null && !hasLength(schoolYear, 1, 20)) {
    errors.push(issue('INVALID_SCHOOL_YEAR', '/options/schoolYear', schoolYear))
  }
  if (alias != null && !hasLength(alias, 0, 100)) {
    errors.push(issue('INVALID_ALIAS', '/options/alias', alias))
  }
}

function validateConverted(rows, report, errors) {
  if (report?.ready_for_import !== true) {
    errors.push(issue('NOT_READY_FOR_IMPORT', '', report?.ready_for_import))
  }
  if (report?.converter_version !== CONVERTER_VERSION) {
    errors.push(issue('CONVERTER_VERSION_MISMATCH', '', report?.converter_version))
  }
  if (!Array.isArray(rows?.classes) || rows.classes.length !== 1) {
    errors.push(issue('INVALID_CLASS_COUNT', '/data', rows?.classes?.length))
    return
  }
  const classId = rows.classes[0]?.id
  for (const records of Object.values(rows)) {
    for (const row of records) {
      if (row.class_id !== classId) {
        errors.push(issue('CLASS_ID_MISMATCH', row.source_path, row.class_id))
      }
    }
  }
}

function mapClass(row, options, cutoverDate, errors, notices) {
  const namePath = row.raw.className == null && row.name != null ? '/className' : row.source_path + '/className'
  if (typeof row.name !== 'string' || row.name.length === 0) {
    errors.push(issue('INVALID_CLASS_NAME', namePath, row.name))
  } else if (!hasLength(row.name, 1, 100)) {
    notices.push(issue('CLASS_NAME_TOO_LONG', namePath, row.name))
  }
  if (row.teacher !== null && typeof row.teacher !== 'string') {
    errors.push(issue('INVALID_CLASS_TEACHER', row.source_path + '/teacher', row.teacher))
  }

  return {
    class_id: row.id,
    source_path: row.source_path,
    name: row.name,
    teacher: row.teacher,
    school_year: options.schoolYear ?? null,
    alias: options.alias ?? null,
    status: options.classStatus,
    cutover_date: cutoverDate,
    class_seq: 0,
    rev: 1,
    last_op_id: null,
  }
}

function mapBatch(batch, snapshot, converterNotices, importNotices, options) {
  const { teacherId, classStatus, schoolYear, alias } = options
  return {
    batch_id: batch.id,
    class_id: batch.class_id,
    converter_version: batch.converter_version,
    importer_version: IMPORTER_VERSION,
    source_hash: batch.source_hash,
    decisions: batch.decisions,
    cutover_date: batch.cutover_date,
    validation_errors: batch.validation_errors,
    converter_notices: converterNotices,
    import_notices: importNotices,
    import_options: { teacherId, classStatus, schoolYear, alias },
    source_snapshot: snapshot,
  }
}

export function planImport(converted, options = {}) {
  const { rows, report } = converted ?? {}
  options ??= {}
  const errors = []
  validateConverted(rows, report, errors)
  validateOptions(options, errors)

  const classId = rows?.classes?.[0]?.id ?? null
  const batch = rows?.migration_batches?.[0]
  const converterNotices = report?.notices ?? []
  const plan = {
    class_id: classId,
    batch_id: batch?.id ?? null,
    errors,
    notices: converterNotices,
  }
  if (errors.length) return plan

  const importNotices = []
  const classRow = mapClass(rows.classes[0], options, batch.cutover_date, errors, importNotices)
  return {
    ...plan,
    notices: [...converterNotices, ...importNotices],
    classRow,
    ownership: { class_id: classId, teacher_id: options.teacherId },
    batch: mapBatch(batch, rows.migration_sources[0].raw, converterNotices, importNotices, options),
  }
}

export function importResult(plan, status, errors = plan.errors, counts = {}) {
  return {
    status,
    batch_id: plan.batch_id,
    class_id: plan.class_id,
    errors,
    notices: plan.notices,
    counts,
  }
}
