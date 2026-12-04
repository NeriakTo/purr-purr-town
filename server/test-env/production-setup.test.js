import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { adminUrl, withTestCluster, withTestDatabase } from './database-fixture.js'
import { setupDatabase } from './setup.js'

const exec = promisify(execFile)
const script = fileURLToPath(new URL('./setup.js', import.meta.url))

test.each([
  ['老師編號', ['--teacher-id', 'fixture'], {}],
  ['老師姓名', ['--teacher-name', 'fixture'], {}],
  ['老師密碼檔', [], { PPT_DEMO_TEACHER_PASSWORD_FILE: '/missing-fixture' }],
])('略過示範老師時拒絕同時指定%s', async (_, args, env) => {
  await expect(exec(process.execPath, [script, '--skip-demo-teacher', ...args], { env }))
    .rejects.toMatchObject({ code: 1, stderr: 'SETUP_DEMO_TEACHER_OPTIONS_CONFLICT\n' })
})

test('直接呼叫建庫也會在連線前拒絕相衝的示範老師參數', async () => {
  await expect(setupDatabase({ skipDemoTeacher: true, demoPassword: 'fixture' }))
    .rejects.toThrow('SETUP_DEMO_TEACHER_OPTIONS_CONFLICT')
})

async function setupWithoutDemo({ adminUrl, database, webPassword }) {
  const directory = await mkdtemp(join(tmpdir(), 'ppt-setup-'))
  try {
    const passwordFile = join(directory, 'web-password')
    await writeFile(passwordFile, webPassword, { mode: 0o600 })
    // Pass the actual cluster URL in memory. Only the synthetic web password needs a fixture file.
    const preload = 'data:text/javascript,' + encodeURIComponent(`
      import fs from 'node:fs/promises'
      import { syncBuiltinESMExports } from 'node:module'
      const originalReadFile = fs.readFile
      fs.readFile = (path, ...args) => path === '/virtual-admin-url'
        ? Promise.resolve(process.env.PPT_T609_ADMIN_URL)
        : originalReadFile(path, ...args)
      syncBuiltinESMExports()
    `)
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', preload, script, '--database', database, '--skip-demo-teacher'], {
        env: {
          PPT_T609_ADMIN_URL: adminUrl,
          PPT_SETUP_ADMIN_URL_FILE: '/virtual-admin-url',
          PPT_WEB_PASSWORD_FILE: passwordFile,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      let stderr = ''
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
      child.once('close', status => resolve({ status, stderr }))
      child.once('error', reject)
    })
    expect(result).toEqual({ status: 0, stderr: '' })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function inspectDatabase(database) {
  let state
  await withTestDatabase(database, async client => {
    const { rows: [schema] } = await client.query(`
      SELECT (SELECT count(*)::int FROM public.teachers) AS teacher_count,
             to_regclass('ppt.classes') IS NOT NULL AS classes,
             to_regclass('ppt_web_state.sessions') IS NOT NULL AS sessions,
             datacl, pg_get_userbyid(datdba) AS owner
      FROM pg_database WHERE datname = current_database()
    `)
    const { rows: roles } = await client.query(`
      SELECT rolname, rolcanlogin, rolconnlimit,
             has_database_privilege(rolname, current_database(), 'CONNECT') AS connect,
             has_database_privilege(rolname, current_database(), 'TEMP') AS temp,
             has_schema_privilege(rolname, 'ppt', 'USAGE') AS ppt_usage,
             has_table_privilege(rolname, 'ppt.classes', 'INSERT') AS insert_classes,
             has_column_privilege(rolname, 'public.teachers', 'passcode_hash', 'SELECT') AS read_hash,
             has_column_privilege(rolname, 'public.teachers', 'updated_at', 'SELECT') AS read_updated_at
      FROM pg_roles WHERE rolname IN ('ppt_owner', 'ppt_web', 'ppt_agent', 'ppt_backup')
      ORDER BY rolname
    `)
    state = { schema, roles }
  })
  return state
}

test.skipIf(!adminUrl)('全新庫略過示範老師，保留兩套新版結構、角色及權限', async () => {
  let baseline
  await withTestCluster(async options => {
    await setupDatabase(options)
    baseline = await inspectDatabase(options.database)
  })
  expect(baseline.schema).toMatchObject({ teacher_count: 1, classes: true, sessions: true, owner: 'ppt_owner' })
  expect(baseline.roles).toHaveLength(4)
  await withTestCluster(async options => {
    await setupWithoutDemo(options)
    expect(await inspectDatabase(options.database)).toEqual({
      ...baseline, schema: { ...baseline.schema, teacher_count: 0 },
    })
  })
}, 30_000)
