import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('./start-api.js', import.meta.url))
const backend = new URL('../v2/index.js', import.meta.url).href
const fixtureKey = 'only-a-placeholder-relay-key-for-tests'
const loader = 'data:text/javascript,' + encodeURIComponent(`
  import { registerHooks } from 'node:module'
  registerHooks({
    load(url, context, next) {
      if (url !== ${JSON.stringify(backend)}) return next(url, context)
      return { format: 'module', shortCircuit: true, source: 'console.log(JSON.stringify(process.env.PPT_V2_RELAY_KEY ?? null))' }
    },
  })
`)

async function start(relayContents, relayEnv = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ppt-start-'))
  try {
    const password = join(directory, 'web-password')
    const relay = join(directory, 'relay-key')
    await writeFile(password, 'placeholder')
    if (relayContents !== undefined) await writeFile(relay, relayContents)
    return await exec(process.execPath, ['--import', loader, entry], {
      env: {
        PPT_V2_DATABASE_PASSWORD_FILE: password,
        PPT_V2_DATABASE_URL_NO_PASSWORD: 'postgresql://ppt_web@db/ppt_fixture',
        ...relayEnv,
        ...(relayContents !== undefined || relayEnv.PPT_V2_RELAY_KEY_FILE === 'missing'
          ? { PPT_V2_RELAY_KEY_FILE: relay } : {}),
      },
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('啟動入口先讀唯讀檔的金鑰再載入後端', async () => {
  const result = await start(fixtureKey + '\r\n', { PPT_V2_RELAY_KEY: 'old-placeholder' })
  expect(JSON.parse(result.stdout)).toBe(fixtureKey)
  expect(result.stderr).toBe('')
})

test.each([
  ['不存在', undefined, { PPT_V2_RELAY_KEY_FILE: 'missing' }, 'SECRET_UNREADABLE'],
  ['空檔', '\r\n', {}, 'SECRET_EMPTY'],
  ['空路徑', undefined, { PPT_V2_RELAY_KEY_FILE: '' }, 'SECRET_UNREADABLE'],
])('轉送金鑰檔%s時拒絕載入後端', async (_, contents, env, error) => {
  await expect(start(contents, { PPT_V2_RELAY_KEY: fixtureKey, ...env })).rejects.toMatchObject({
    code: 1, stdout: '', stderr: error + ' PPT_V2_RELAY_KEY_FILE\n',
  })
})

test('未指定金鑰檔時保留原有環境值與未設定狀態', async () => {
  expect(JSON.parse((await start(undefined, { PPT_V2_RELAY_KEY: fixtureKey })).stdout)).toBe(fixtureKey)
  expect(JSON.parse((await start()).stdout)).toBeNull()
})
