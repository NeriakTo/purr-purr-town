import { IMPORTER_VERSION } from './plan.js'

const converterTables = [
  'classes', 'students', 'accounts', 'transactions', 'groups', 'announcements', 'seats', 'comments',
  'tasks', 'submissions', 'rules', 'settings_entries', 'products', 'inventory_items',
  'jobs', 'job_assignments', 'daily_duties',
]
const maxDetails = 50
const knownPathSegments = new Set(`
  classId className data teacher students logs settings updatedAt
  currentSemester taskTypes groupAliases announcements jobs behaviorRules shop currency ruleCategories
  jobAssignments automation seatingChart semesterPeriods dailyDuty dutyJobId storeItems currencyRates
  id uuid name number seatNumber group gender avatar inactive bank inventory comments taskExemptRules
  icon price priceUnit stock initialStock description products
  balance totalEarned transactions date amount reason type correctedTxId voided excludeFromTotal
  itemId purchasedAt rawComment polishedComment motto analysis locked lockedComment lockedMotto
  status errorMessage generatedAt modelUsed keyword taskType keywords
  tasks title createdAt dueDate salary cycle category studentIds paid
  rows cols grid objects customObjects perspective label color text rotate start end
  dailyQuestBonus latePenalty missingPenalty base tier1 tier2 fish cookie rate
  decisions cutoverDate options teacherId classStatus schoolYear alias mode
`.trim().split(/\s+/))

const dynamicKeyParents = [
  /^\/data\/settings\/(?:groupAliases|semesterPeriods|jobAssignments)$/,
  /^\/data\/settings\/seatingChart\/(?:grid|objects)$/,
  /^\/data\/students\/[0-9]+\/comments$/,
  /^\/data\/logs\/[0-9]+\/status(?:\/[^/]*)?$/,
]

export function maskErrorPath(path) {
  if (path === '') return ''
  return path.split('/').map((segment, index, segments) => {
    if (index === 0) return ''
    const parent = segments.slice(0, index).join('/')
    if (dynamicKeyParents.some(pattern => pattern.test(parent))) return '*'
    return knownPathSegments.has(segment) || /^[0-9]+$/.test(segment) ? segment : '*'
  }).join('/')
}

function countByCode(entries) {
  const counts = {}
  for (const { code } of entries) counts[code] = (counts[code] ?? 0) + 1
  return counts
}

function summarizeDuplicates(errors) {
  return errors.filter(({ code }) => code === 'DUPLICATE_SEAT_NUMBER').map(({ value }) => ({
    seat_number: value.seat_number,
    student_paths: value.student_paths.map(maskErrorPath),
  }))
}

function summarizeVerification(verification) {
  if (!verification) return null
  const { ok, checked, mismatches } = verification
  return {
    ok,
    checked,
    mismatch_count: mismatches.length,
    mismatches: mismatches.slice(0, maxDetails).map(({ table, field, kind }) => ({ table, field, kind })),
  }
}

export function summarizeImport(database, converted, result, verification, mode) {
  const { report, rows } = converted
  const errors = [...converted.errors, ...result.errors]
  const legacySeats = rows.students.filter(({ raw }) =>
    raw.number == null && raw.seatNumber != null && raw.seatNumber !== '',
  )
  return {
    database,
    mode,
    status: result.status,
    class_id: result.class_id,
    batch_id: result.batch_id,
    converter_version: report.converter_version,
    importer_version: IMPORTER_VERSION,
    converter_row_counts: {
      ...Object.fromEntries(converterTables.map(table => [table, report.row_counts[table]])),
      effects: report.row_counts.legacy_effects,
    },
    counts: result.counts,
    error_counts: countByCode(errors),
    error_paths: errors.slice(0, maxDetails).map(({ path }) => maskErrorPath(path)),
    notice_counts: countByCode(result.notices),
    duplicate_seat_numbers: summarizeDuplicates(errors),
    legacy_seat_only_count: legacySeats.length,
    seating_source: rows.settings_entries.some(row => row.key === 'seatingChart') ? 'source' : 'default',
    verification: summarizeVerification(verification),
  }
}
