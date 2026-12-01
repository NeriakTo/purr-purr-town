import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, onTestFinished } from 'vitest'

const fakeAgy = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
const local = name => new URL(name, import.meta.url)
const scenario = JSON.parse(readFileSync(local('scenario.json')))
const report = entry => appendFileSync(local('calls.ndjson'), JSON.stringify(entry) + '\\n')
process.on('SIGTERM', () => {
  report({ signal: 'SIGTERM' })
  if (!scenario.ignoreTerm) process.exit(0)
})
let stdin = ''
for await (const chunk of process.stdin) stdin += chunk
const argv = process.argv.slice(2)
const schemaPath = argv[argv.indexOf('--json-schema') + 1]
report({ pid: process.pid, argv, stdin, cwd: process.cwd(), env: process.env,
  schema: schemaPath && existsSync(schemaPath) ? JSON.parse(readFileSync(schemaPath)) : null,
})
if (scenario.hold) {
  while (!existsSync(local('release'))) await new Promise(resolve => setTimeout(resolve, 15))
}
process.stderr.write('WALLE_PRIVATE_MARK')
process.stdout.write(scenario.output)
process.exitCode = scenario.exitCode ?? 0
`

export const cliFields = { comment: '3號、13號、7號', motto: '3號測試箴言', analysis: '3號測試分析' }
export function terminal(response = JSON.stringify(cliFields), status = 'SUCCESS') {
  return JSON.stringify({ event: 'result', result: { status, response } }) + '\n'
}

export async function fakeWalle(scenario = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ppt-fake-walle-')))
  const work = await mkdir(join(root, 'work'), { recursive: true })
  const executable = join(root, 'fake-agy.mjs')
  const env = {
    PPT_V2_WALLE_AGY_PATH: executable,
    PPT_V2_WALLE_AGENT: 'fake-comments',
    PPT_V2_WALLE_WORK_DIR: work,
    PPT_V2_WALLE_INPUT_MODE: 'stdin',
    PPT_V2_WALLE_TIMEOUT_MS: '120000',
    PPT_V2_DATABASE_URL: 'WALLE_PRIVATE_DATABASE_MARK',
    PPT_TEST_DATABASE_URL: 'WALLE_PRIVATE_TEST_DATABASE_MARK',
    PPT_V2_RELAY_KEY: 'WALLE_PRIVATE_RELAY_MARK',
    NODE_OPTIONS: 'WALLE_PRIVATE_NODE_MARK',
    HOME: root,
    LANG: 'C',
    PATH: '/usr/bin:/bin',
  }
  await writeFile(executable, '#!' + process.execPath + '\n' + fakeAgy, { mode: 0o700 })
  await setScenario(scenario)
  onTestFinished(() => rm(root, { recursive: true, force: true }))

  async function entries() {
    const source = await readFile(join(root, 'calls.ndjson'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    return source.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  }

  async function setScenario(options) {
    await writeFile(join(root, 'scenario.json'), JSON.stringify({
      output: '{"event":"init"}\n{"event":"step_update","text_delta":"假片段"}\n' + terminal(),
      ...options,
    }))
  }

  async function starts() {
    return (await entries()).filter(entry => entry.pid)
  }

  return {
    env, entries, setScenario, starts,
    async started() {
      await expect.poll(async () => (await starts()).length).toBeGreaterThan(0)
      return (await starts())[0]
    },
    release: () => writeFile(join(root, 'release'), ''),
    async expectTerminated() {
      await expect.poll(async () => (await entries()).filter(entry => entry.signal)).toEqual([{ signal: 'SIGTERM' }])
    },
  }
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
    return false
  }
}
