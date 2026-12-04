import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { chmod, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { resolveBackendOrigin, resolveGasUrl } from '../../config/revamp-endpoints.js'
import { TEST_HOOK_GLOBAL } from '../../src/revamp/testing/constants.js'
import { PROBE_DB_NAME } from '../../src/revamp/testing/hooks/idb-probe.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const revampRoot = join(root, 'src', 'revamp')
const defaultApiVersion = '11a5f53'
const markers = [TEST_HOOK_GLOBAL, PROBE_DB_NAME]
const productMarkers = ['ppt-student-mode__card']

function requireGasUrl(value) {
  const message = 'PPT_GAS_URL 須為 HTTPS 的 /exec 網址'
  let url
  try {
    url = resolveGasUrl(value)
  } catch {
    throw new Error(message)
  }
  if (!url || !new URL(url).pathname.endsWith('/exec')) throw new Error(message)
  return url
}

function configureBuild(mode, origin, withGas) {
  if (!['production', 'test'].includes(mode)) throw new Error('建置模式須為 production 或 test')
  if (URL.parse(origin)?.origin !== origin || !resolveBackendOrigin(origin)) {
    throw new Error('站台來源須為 HTTPS origin 或本機 loopback HTTP origin')
  }
  const inheritedOrigin = process.env.PPT_BACKEND_ORIGIN
  if (inheritedOrigin && inheritedOrigin !== origin) throw new Error('PPT_BACKEND_ORIGIN 與站台來源不同')
  if (withGas && mode !== 'production') throw new Error('--with-gas 只允許 production 模式')
  if (!withGas && process.env.PPT_GAS_URL) throw new Error('PPT_GAS_URL 必須留空')
  const gasUrl = withGas ? requireGasUrl(process.env.PPT_GAS_URL) : ''
  const version = mode === 'production' ? process.env.PPT_API_VERSION?.trim() : undefined
  if (withGas && !version) throw new Error('--with-gas 須設定 PPT_API_VERSION')

  Object.assign(process.env, {
    NODE_ENV: 'production', PPT_BASE_PATH: '/', PPT_BACKEND_ORIGIN: origin, PPT_GAS_URL: gasUrl,
  })
  return { gasUrl, apiVersion: version || defaultApiVersion }
}

function captureModules(modules) {
  return {
    name: 'record-test-site-modules',
    writeBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        for (const id of output.type === 'chunk' ? output.moduleIds : output.originalFileNames ?? []) {
          modules.add(resolve(revampRoot, id.split('?')[0]))
        }
      }
    },
  }
}

async function inspectOutput(dir, modules, mode, origin, gasUrl) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name)
    const name = relative(dir, path).split(sep).join('/')
    if (entry.isDirectory() && name === 'assets') continue
    if (!entry.isFile() || !/^(index\.html|assets\/[\w.@-]+-[\w-]{8}\.(css|js|png|svg|webp))$/.test(name)) {
      throw new Error('建置產物含有未允許的檔案')
    }
    files.push(name)
  }

  const html = await readFile(join(dir, 'index.html'), 'utf8')
  const sources = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(([, path]) => path)
  if (!sources.length || !sources.every(path => path.startsWith('/assets/') && files.includes(path.slice(1)))) {
    throw new Error('入口頁資產必須全部位於根目錄的 /assets/')
  }

  const manifest = []
  const foundMarkers = new Set()
  const outputMarkers = [...markers, ...productMarkers]
  let foundOrigin = false
  let foundGasUrl = false
  for (const name of files.sort()) {
    const path = join(dir, name)
    const contents = await readFile(path)
    await chmod(path, 0o644)
    if (name.endsWith('.js')) {
      if (contents.includes(JSON.stringify(origin))) foundOrigin = true
      if (gasUrl && contents.includes(JSON.stringify(gasUrl))) foundGasUrl = true
    }
    for (const marker of outputMarkers) {
      if (contents.includes(marker)) foundMarkers.add(marker)
    }
    manifest.push(`${createHash('sha256').update(contents).digest('hex')}  ${name}\n`)
  }
  if (!foundOrigin) throw new Error('JavaScript 產物缺少指定的同源端點')
  if (gasUrl && !foundGasUrl) throw new Error('JavaScript 產物缺少指定的轉送端點')

  const hasModeModule = folder => [...modules].some(id => id.startsWith(join(revampRoot, folder) + sep))
  const expectedTestBuild = mode === 'test'
  const foundTestMarkerCount = markers.filter(marker => foundMarkers.has(marker)).length
  if (hasModeModule('testing') !== expectedTestBuild || !hasModeModule('student-mode')
    || foundTestMarkerCount !== (expectedTestBuild ? markers.length : 0)
    || productMarkers.some(marker => !foundMarkers.has(marker))) {
    throw new Error('產物裡的測試模組或識別字與指定模式不符')
  }
  return createHash('sha256').update(manifest.join('')).digest('hex')
}

async function main() {
  const [mode, origin, output, ...extra] = process.argv.slice(2)
  const withGas = extra.length === 1 && extra[0] === '--with-gas'
  if (!mode || !origin || !output || (extra.length && !withGas)) {
    throw new Error('用法：node deploy/test-env/build-web.js <production|test> <站台來源> <新產物目錄>')
  }
  const { gasUrl, apiVersion } = configureBuild(mode, origin, withGas)
  const target = resolve(output)
  if (lstatSync(target, { throwIfNoEntry: false })) throw new Error('產物目錄已存在')

  const frontendChanges = execFileSync('git', [
    'status', '--porcelain', '--', 'src/revamp', 'config', 'vite.revamp.config.js', 'package.json', 'package-lock.json',
  ], { cwd: root, encoding: 'utf8' })
  if (frontendChanges) throw new Error('請先提交前端改動，讓版本檔對應可重建的提交')
  const revision = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const staging = await mkdtemp(join(dirname(target), '.web-build-'))
  try {
    const dist = join(staging, 'dist')
    const modules = new Set()
    await build({
      configFile: join(root, 'vite.revamp.config.js'),
      envFile: false,
      mode,
      build: { outDir: dist, emptyOutDir: true, sourcemap: false },
      plugins: [captureModules(modules)],
    })
    const sha256 = await inspectOutput(dist, modules, mode, origin, gasUrl)
    const version = { revision, mode, apiVersion, sha256 }
    const versionPath = join(dist, 'version.json')
    await writeFile(versionPath, JSON.stringify(version, null, 2) + '\n')
    // 打包端可使用私有 umask，映像內的 Nginx worker 仍須能讀取公開產物。
    await Promise.all([
      chmod(dist, 0o755), chmod(join(dist, 'assets'), 0o755), chmod(versionPath, 0o644),
    ])
    execFileSync('tar', ['-czf', join(staging, 'web-dist.tar.gz'), '-C', staging, 'dist'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
    await rename(staging, target)
    console.log(JSON.stringify(version))
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

try {
  await main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
