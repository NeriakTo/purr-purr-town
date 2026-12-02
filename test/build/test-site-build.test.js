import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { TEST_HOOK_GLOBAL } from '../../src/revamp/testing/constants.js'
import { PROBE_DB_NAME } from '../../src/revamp/testing/hooks/idb-probe.js'

const run = promisify(execFile)
const root = fileURLToPath(new URL('../../', import.meta.url))
const script = join(root, 'deploy/test-env/build-web.js')
const origin = `http://127.0.0.1:${process.env.PPT_E2E_WEB_PORT ?? '4181'}`
const productMarker = 'ppt-student-mode__card'
const guardDiagnostic = /產物裡的測試模組或識別字與指定模式不符/
let workDir

beforeAll(async () => {
  const cache = process.env.PPT_BUILD_TEST_OUTPUT ?? join(root, 'node_modules/.cache')
  await mkdir(cache, { recursive: true })
  workDir = await mkdtemp(join(cache, 'test-site-build-'))
})

afterAll(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true })
})

function siteBuild(mode, output, settings = {}, nodeArgs = []) {
  return run('/bin/sh', ['-c', 'umask 077; exec "$@"', 'sh', process.execPath, ...nodeArgs, script, mode, origin, output], {
    cwd: root,
    env: {
      ...process.env, PPT_BASE_PATH: '/ignored/', PPT_BACKEND_ORIGIN: '', PPT_GAS_URL: '', ...settings,
    },
  })
}

function fakeBundle({ studentModule = true, testModule = false, testMarker = '' } = {}) {
  const asset = 'assets/fixture-12345678.js'
  const moduleIds = ['main.jsx']
  if (studentModule) moduleIds.push('student-mode/StudentMode.jsx')
  if (testModule) moduleIds.push('testing/install.js')

  // 只替換 Vite 建置，讓封存命令以真正的守衛檢查各自獨立的反例。
  const vite = `
    import { mkdir, writeFile } from 'node:fs/promises'
    import { join } from 'node:path'
    export async function build({ build: { outDir }, plugins }) {
      await mkdir(join(outDir, 'assets'), { recursive: true })
      await writeFile(join(outDir, 'index.html'), ${JSON.stringify(`<script type="module" src="/${asset}"></script>`)})
      await writeFile(join(outDir, ${JSON.stringify(asset)}), ${JSON.stringify(JSON.stringify([origin, productMarker, testMarker]))})
      plugins[0].writeBundle({}, { asset: { type: 'chunk', moduleIds: ${JSON.stringify(moduleIds)} } })
    }
  `
  const viteUrl = `data:text/javascript,${encodeURIComponent(vite)}`
  const preload = `
    import { registerHooks } from 'node:module'
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'vite') return { url: ${JSON.stringify(viteUrl)}, shortCircuit: true }
        return nextResolve(specifier, context)
      }
    })
  `
  return ['--import', `data:text/javascript,${encodeURIComponent(preload)}`]
}

test.each([
  ['異源後端', { PPT_BACKEND_ORIGIN: 'https://other.example' }, /PPT_BACKEND_ORIGIN 與站台來源不同/],
  ['非空 GAS', { PPT_GAS_URL: 'https://relay.example' }, /PPT_GAS_URL 必須留空/],
])('建置前拒絕%s且不寫出產物', async (name, settings, diagnostic) => {
  const target = join(workDir, name)
  await expect(siteBuild('test', target, settings)).rejects.toThrow(diagnostic)
  await expect(readdir(target)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('根路徑正式與測試封存的模式、同源、檔案範圍及雜湊皆符合實際產物', async () => {
  for (const mode of ['production', 'test']) {
    const target = join(workDir, mode)
    await siteBuild(mode, target, { PPT_BACKEND_ORIGIN: origin })
    const dist = join(target, 'dist')
    const html = await readFile(join(dist, 'index.html'), 'utf8')
    expect(html).toMatch(/<script[^>]+src="\/assets\/[^"]+\.js"/)
    expect(html).not.toMatch(/\/ignored\/|https?:\/\//)

    const files = ['index.html', ...(await readdir(join(dist, 'assets'))).map(file => 'assets/' + file)].sort()
    expect(files.filter(file => file.endsWith('.map'))).toEqual([])
    const outputs = await Promise.all(files.map(file => readFile(join(dist, file))))
    const scripts = outputs.filter((_, index) => files[index].endsWith('.js'))
    expect(scripts.some(bytes => bytes.includes(JSON.stringify(origin)))).toBe(true)
    for (const marker of [TEST_HOOK_GLOBAL, PROBE_DB_NAME]) {
      expect(outputs.some(bytes => bytes.includes(marker)), marker).toBe(mode === 'test')
    }
    expect(outputs.some(bytes => bytes.includes(productMarker)), productMarker).toBe(true)

    const hash = createHash('sha256')
    for (const [index, file] of files.entries()) {
      hash.update(createHash('sha256').update(outputs[index]).digest('hex') + '  ' + file + '\n')
    }
    const version = JSON.parse(await readFile(join(dist, 'version.json'), 'utf8'))
    expect(version).toEqual({ revision: expect.stringMatching(/^[a-f0-9]{12,}$/), mode, apiVersion: '11a5f53', sha256: hash.digest('hex') })
    for (const directory of [dist, join(dist, 'assets')]) {
      expect((await stat(directory)).mode & 0o777).toBe(0o755)
    }
    for (const file of [...files, 'version.json']) {
      expect((await stat(join(dist, file))).mode & 0o777).toBe(0o644)
    }
    const { stdout } = await run('tar', ['-tzf', join(target, 'web-dist.tar.gz')])
    expect(stdout.trim().split('\n').filter(path => !path.endsWith('/')).sort()).toEqual(
      [...files, 'version.json'].map(file => 'dist/' + file).sort(),
    )
  }
}, 120_000)

test('正式封存拒絕缺少學生點收模組的產物', async () => {
  const target = join(workDir, 'missing-student-module')
  await expect(siteBuild('production', target, {}, fakeBundle({ studentModule: false }))).rejects.toThrow(guardDiagnostic)
  await expect(readdir(target)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('正式封存拒絕混入測試模組或任一測試標記的產物', async () => {
  const fixtures = [
    ['testing-module', { testModule: true }],
    ['test-hook-global', { testMarker: TEST_HOOK_GLOBAL }],
    ['probe-db-name', { testMarker: PROBE_DB_NAME }],
  ]
  for (const [name, fixture] of fixtures) {
    const target = join(workDir, name)
    await expect(siteBuild('production', target, {}, fakeBundle(fixture)), name).rejects.toThrow(guardDiagnostic)
    await expect(readdir(target)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})
