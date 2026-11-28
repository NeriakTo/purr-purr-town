import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import pg from 'pg'
import { convert } from '../../migration/convert.js'
import { decisionInputError } from '../../migration/decisions.js'
import { isEntryPoint, readSecret } from '../../test-env/secrets.js'
import { importConvertedClass, verifyImportedClass } from './index.js'
import { DEFAULT_IMPORT_MODE, isImportMode } from './plan.js'
import { summarizeImport } from './summary.js'

const cliOptions = {
  database: { type: 'string' },
  'teacher-id': { type: 'string' },
  'class-status': { type: 'string' },
  'school-year': { type: 'string' },
  alias: { type: 'string' },
  decisions: { type: 'string' },
  mode: { type: 'string' },
}
const reservedDatabases = new Set(['postgres', 'template0', 'template1'])
const sslModeAliases = new Set(['prefer', 'require', 'verify-ca'])
const adminUrlFile = 'PPT_IMPORT_ADMIN_URL_FILE'

function isTargetName(database) {
  return Boolean(database?.trim()) && Buffer.byteLength(database) <= 63
    && !database.includes('\0') && !/^postgres(?:ql)?:/i.test(database)
    && !reservedDatabases.has(database)
}

function parseImportArgs(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: cliOptions, allowPositionals: true })
  const [sourcePath] = positionals
  const {
    database, 'teacher-id': teacherId, 'class-status': classStatus, 'school-year': schoolYear, alias,
    mode = DEFAULT_IMPORT_MODE,
  } = values
  if (positionals.length !== 1 || !sourcePath || sourcePath !== argv[0] || sourcePath.startsWith('--')
    || !isTargetName(database) || !teacherId || !['active', 'archived'].includes(classStatus)
    || (schoolYear !== undefined && (!schoolYear.length || [...schoolYear].length > 20))
    || (alias !== undefined && [...alias].length > 100) || values.decisions === undefined || !isImportMode(mode)) return null
  return { database, sourcePath, options: { teacherId, classStatus, schoolYear, alias, mode }, decisionsJson: values.decisions }
}

async function readSourceFile(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

async function openTargetConnection(database, env) {
  const url = new URL(await readSecret(adminUrlFile, env))
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('IMPORT_ADMIN_URL_INVALID')
  url.pathname = '/' + encodeURIComponent(database)
  url.searchParams.delete('dbname')
  url.searchParams.delete('database')

  // Keep the driver's default verification semantics without its alias warning on stderr.
  const sslMode = url.searchParams.getAll('sslmode').at(-1)
  if (url.searchParams.getAll('uselibpqcompat').at(-1) !== 'true' && sslModeAliases.has(sslMode)) {
    url.searchParams.set('sslmode', 'verify-full')
  }
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000 })
  if (client.database !== database) throw new Error('IMPORT_DATABASE_MISMATCH')
  let connectionError
  client.on('error', error => { connectionError ??= error })
  try {
    await client.connect()
  } catch (error) {
    await client.end()
    throw error
  }
  return {
    client,
    async close() {
      await client.end()
      if (connectionError) throw connectionError
    },
  }
}

async function targetError(client, database) {
  const actual = await client.query('SELECT current_database() AS database')
  if (actual.rows[0]?.database !== database) return 'IMPORT_DATABASE_MISMATCH'
  await client.query('SET ROLE ppt_owner')
  const role = await client.query('SELECT current_user AS role')
  if (role.rows[0]?.role !== 'ppt_owner') return 'IMPORT_ROLE_MISMATCH'
  const batchTable = await client.query("SELECT to_regclass('ppt.migration_batches') AS batch_table")
  if (!batchTable.rows[0]?.batch_table) return 'IMPORT_BATCH_TABLE_MISSING'
  return null
}

async function importOnTarget({ client, close }, database, converted, options) {
  try {
    const error = await targetError(client, database)
    if (error) return { error }
    const result = await importConvertedClass(client, converted, options)
    const verification = result.status === 'rejected' ? null : await verifyImportedClass(client, converted, options)
    return { result, verification }
  } finally {
    await close()
  }
}

function fail(stderr, code, error) {
  const sqlstate = typeof error?.code === 'string' && /^(?:[0-9][0-9A-Z]|F0|HV|P0|XX)[0-9A-Z]{3}$/.test(error.code)
    ? ' ' + error.code : ''
  stderr.write(code + sqlstate + '\n')
  return 2
}

export async function runImportCli(argv, {
  env = process.env, readSource = readSourceFile, openConnection = openTargetConnection,
  stdout = process.stdout, stderr = process.stderr,
} = {}) {
  let args
  try {
    args = parseImportArgs(argv)
  } catch {
    return fail(stderr, 'IMPORT_ARGUMENTS_INVALID')
  }
  if (!args) return fail(stderr, 'IMPORT_ARGUMENTS_INVALID')

  let decisions
  try {
    decisions = JSON.parse(args.decisionsJson)
  } catch {
    return fail(stderr, 'IMPORT_DECISIONS_INVALID')
  }
  if (decisionInputError(decisions)) return fail(stderr, 'IMPORT_DECISIONS_INVALID')

  let converted
  try {
    converted = convert(await readSource(args.sourcePath), { decisions })
  } catch {
    return fail(stderr, 'IMPORT_SOURCE_INVALID')
  }

  let outcome
  try {
    const connection = await openConnection(args.database, env)
    outcome = await importOnTarget(connection, args.database, converted, args.options)
  } catch (error) {
    return fail(stderr, 'IMPORT_DATABASE_ERROR', error)
  }
  if (outcome.error) return fail(stderr, outcome.error)

  const { result, verification } = outcome
  let summary
  try {
    summary = JSON.stringify(summarizeImport(args.database, converted, result, verification, args.options.mode))
  } catch {
    return fail(stderr, 'IMPORT_SUMMARY_ERROR')
  }
  stdout.write(summary + '\n')
  return verification?.ok ? 0 : 1
}

if (isEntryPoint(import.meta.url)) process.exitCode = await runImportCli(process.argv.slice(2))
