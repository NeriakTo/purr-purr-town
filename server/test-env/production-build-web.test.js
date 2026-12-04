import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'

const exec = promisify(execFile)
const builder = fileURLToPath(new URL('../../deploy/test-env/build-web.js', import.meta.url))
const origin = 'https://ppt.example.com'
const relay = 'https://script.google.com/macros/s/fixture/exec'
const apiVersion = 'abc123def456'

async function withBuild(work) {
  const directory = await mkdtemp(join(tmpdir(), 'ppt-web-'))
  const output = join(directory, 'release')
  try {
    const run = (mode, flags, variables = {}, nodeOptions = []) => exec(process.execPath, [
      ...nodeOptions, builder, mode, origin, output, ...flags,
    ], { env: { PATH: process.env.PATH, ...variables } })
    await work({ run, output })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test.each([
  ['test 模式', 'test', { PPT_GAS_URL: relay, PPT_API_VERSION: apiVersion }, /只允許 production/],
  ['未設定 URL', 'production', { PPT_API_VERSION: apiVersion }, /PPT_GAS_URL.*HTTPS.*\/exec/],
  ['HTTP URL', 'production', { PPT_GAS_URL: relay.replace('https:', 'http:'), PPT_API_VERSION: apiVersion }, /PPT_GAS_URL.*HTTPS.*\/exec/],
  ['非 exec URL', 'production', { PPT_GAS_URL: relay.replace('/exec', '/dev'), PPT_API_VERSION: apiVersion }, /PPT_GAS_URL.*HTTPS.*\/exec/],
  ['未設定後端版本', 'production', { PPT_GAS_URL: relay }, /PPT_API_VERSION/],
])('帶轉送建置拒絕%s', async (_, mode, vars, error) => {
  await withBuild(async ({ run }) => {
    await expect(run(mode, ['--with-gas'], vars)).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(error) })
  })
})

test('未指定帶轉送時仍要求 PPT_GAS_URL 留空', async () => {
  await withBuild(async ({ run }) => {
    await expect(run('production', [], { PPT_GAS_URL: relay })).rejects.toMatchObject({
      code: 1, stderr: 'PPT_GAS_URL 必須留空\n',
    })
  })
})

test.each([
  ['production', ['--with-gas'], { PPT_GAS_URL: relay, PPT_API_VERSION: apiVersion }, apiVersion, true],
  ['production', [], { PPT_API_VERSION: apiVersion }, apiVersion, false],
  ['test', [], {}, '11a5f53', false],
])('%s 網頁建置記錄後端版本並核對端點 %j', async (mode, flags, vars, version, hasRelay) => {
  await withBuild(async ({ run, output }) => {
    await run(mode, flags, vars)
    const dist = join(output, 'dist')
    const manifest = JSON.parse(await readFile(join(dist, 'version.json'), 'utf8'))
    expect(manifest).toMatchObject({ mode, apiVersion: version, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })
    const assets = await readdir(join(dist, 'assets'))
    const javascript = (await Promise.all(assets.filter(name => name.endsWith('.js'))
      .map(name => readFile(join(dist, 'assets', name), 'utf8')))).join('\n')
    expect(javascript).toContain(JSON.stringify(origin))
    expect(javascript.includes(JSON.stringify(relay))).toBe(hasRelay)
  })
}, 60_000)

test('帶轉送建置發現產物漏了轉送端點時拒絕發布', async () => {
  const viteFixture = 'data:text/javascript,' + encodeURIComponent(`
    import { mkdir, writeFile } from 'node:fs/promises'
    import { join } from 'node:path'
    export async function build({ build: { outDir }, plugins }) {
      const asset = '/assets/app-12345678.js'
      await mkdir(join(outDir, 'assets'), { recursive: true })
      await writeFile(join(outDir, 'index.html'), '<script src="' + asset + '"></script>')
      await writeFile(join(outDir, asset), JSON.stringify(${JSON.stringify(origin)}) + '; "ppt-student-mode__card"')
      plugins[0].writeBundle({}, { app: { type: 'chunk', moduleIds: ['student-mode/fixture.js'] } })
    }
  `)
  const loader = 'data:text/javascript,' + encodeURIComponent(`
    import { registerHooks } from 'node:module'
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier === 'vite' && context.parentURL === ${JSON.stringify(new URL('../../deploy/test-env/build-web.js', import.meta.url).href)}) {
          return { url: ${JSON.stringify(viteFixture)}, shortCircuit: true }
        }
        return next(specifier, context)
      },
    })
  `)
  await withBuild(async ({ run, output }) => {
    await expect(run('production', ['--with-gas'], { PPT_GAS_URL: relay, PPT_API_VERSION: apiVersion }, ['--import', loader]))
      .rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/產物缺少指定的轉送端點/) })
    await expect(readdir(output)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
