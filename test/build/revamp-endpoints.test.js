import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveBackendOrigin, resolveGasUrl } from '../../config/revamp-endpoints.js'
import revampConfig from '../../vite.revamp.config.js'

const origin = 'https://backend.invalid'
const relay = 'https://relay.invalid/exec'
const root = fileURLToPath(new URL('../..', import.meta.url))

afterEach(() => vi.unstubAllEnvs())

it('省略位址回空字串，合法位址原樣通過', () => {
  for (const check of [resolveBackendOrigin, resolveGasUrl]) {
    expect(check()).toBe('')
    expect(check('')).toBe('')
  }
  for (const url of [origin, origin + '/', 'http://localhost:8080', 'http://127.0.0.1']) {
    expect(resolveBackendOrigin(url)).toBe(url)
  }
  expect(resolveGasUrl(relay)).toBe(relay)
})

it.each(['/api/v2', '?q=1', '?', '#', '/a/..', '/.'])('來源帶 %s 時錯誤指出變數', suffix => {
  expect(() => resolveBackendOrigin(origin + suffix)).toThrow('PPT_BACKEND_ORIGIN')
})

it.each(['https://fake:fake@backend.invalid', 'https://@backend.invalid', 'http://backend.invalid', 'http://127.1', 'https:backend.invalid'])(
  '拒絕不合規來源 %s', url => { expect(() => resolveBackendOrigin(url)).toThrow('PPT_BACKEND_ORIGIN') },
)

it.each([relay + '?q=1', relay + '#', 'http://relay.invalid/exec', 'https://fake@relay.invalid/exec'])(
  '拒絕不合規轉送網址 %s', url => { expect(() => resolveGasUrl(url)).toThrow('PPT_GAS_URL') },
)

it('建置常數在未設時有定義，設定時帶入原值', () => {
  vi.stubEnv('PPT_BACKEND_ORIGIN', undefined)
  vi.stubEnv('PPT_GAS_URL', undefined)
  const getDefine = () => revampConfig({ command: 'build', mode: 'production' }).define
  expect(getDefine()).toMatchObject({ __PPT_BACKEND_ORIGIN__: '""', __PPT_GAS_URL__: '""' })
  vi.stubEnv('PPT_BACKEND_ORIGIN', origin)
  vi.stubEnv('PPT_GAS_URL', relay)
  expect(getDefine()).toMatchObject({
    __PPT_BACKEND_ORIGIN__: JSON.stringify(origin), __PPT_GAS_URL__: JSON.stringify(relay),
  })
})

it('設定的後端位址進入正式入口引用的程式產物', async () => {
  const cache = join(root, 'node_modules', '.cache', 'revamp-endpoints-test')
  await mkdir(cache, { recursive: true })
  const dir = await mkdtemp(join(cache, 'production-'))
  try {
    const env = { ...process.env, PPT_BACKEND_ORIGIN: origin, PPT_GAS_URL: '', PPT_BASE_PATH: '/' }
    for (const key of Object.keys(env)) {
      if (key === 'NODE_ENV' || key.startsWith('VITEST')) delete env[key]
    }
    const output = join(dir, 'dist')
    await promisify(execFile)(process.execPath, [
      join(root, 'test/build/run-revamp-build.js'), 'production', output, join(dir, 'modules.json'),
    ], { cwd: root, env, timeout: 80_000, maxBuffer: 16 * 1024 * 1024 })
    const html = await readFile(join(output, 'index.html'), 'utf8')
    const entries = await readdir(join(output, 'assets'))
    const scripts = entries.filter(file => file.endsWith('.js') && html.includes('/assets/' + file))
    const code = await Promise.all(scripts.map(file => readFile(join(output, 'assets', file), 'utf8')))
    expect(code.some(source => source.includes(JSON.stringify(origin)))).toBe(true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 90_000)
