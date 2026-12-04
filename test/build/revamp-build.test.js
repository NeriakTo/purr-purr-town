import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_HOOK_GLOBAL } from '../../src/revamp/testing/constants.js'
import { PROBE_DB_NAME } from '../../src/revamp/testing/hooks/idb-probe.js'
import { backend, record, startStudent, stopStudent, taskId, villager } from '../../e2e/confirmation-fixture.js'
import { active, button, cardButton, intercept, origins, signIn } from '../../e2e/teacher-entry-fixture.js'
import revampConfig from '../../vite.revamp.config.js'
import { readE2eSettings } from '../../scripts/e2e/settings.js'

// 以子程序跑真正的建置（run-revamp-build.js，用 vite.revamp.config.js），不在 vitest 程序裡建置：
// vitest 會設 NODE_ENV=test，同一程序內建置可能不是正式建置。
// 子程序另外回報進到產物的原始模組清單，測試據此檢查 src/revamp/testing/ 底下的檔案有沒有進正式建置。
const run = promisify(execFile)
const root = fileURLToPath(new URL('../..', import.meta.url))
const runner = join(root, 'test', 'build', 'run-revamp-build.js')
const revampRoot = join(root, 'src', 'revamp')
const testingDir = join(revampRoot, 'testing')
const studentModeDir = join(revampRoot, 'student-mode')
const distDir = join(root, 'dist')
// 建置輸出寫在倉庫內、已被 git 忽略的 node_modules/.cache/ 底下，不寫系統暫存目錄：
// 之後的施工會在只准寫倉庫目錄的沙箱裡跑 npm test。eslint 與 vitest 都不掃 node_modules。
const buildWorkRoot = process.env.PPT_BUILD_TEST_OUTPUT ?? join(root, 'node_modules', '.cache', 'revamp-build-test')
const markers = [TEST_HOOK_GLOBAL, PROBE_DB_NAME]
const outDirs = []

function buildEnv(extra) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key === 'NODE_ENV' || key === 'PPT_BASE_PATH' || key.startsWith('VITEST')) delete env[key]
  }
  return { ...env, ...extra }
}

async function build({ mode, env = {} }) {
  await mkdir(buildWorkRoot, { recursive: true })
  const workDir = await mkdtemp(join(buildWorkRoot, `${mode}-`))
  outDirs.push(workDir)
  const outDir = join(workDir, 'dist')
  const reportFile = join(workDir, 'modules.json')
  await run(process.execPath, [runner, mode, outDir, reportFile], { cwd: root, env: buildEnv(env), maxBuffer: 16 * 1024 * 1024 })
  const modules = JSON.parse(await readFile(reportFile, 'utf8')).map(normalizeModuleId)
  return { dir: outDir, files: await readOutput(outDir), modules }
}

// 模組編號可能帶 \0 前綴（虛擬模組）或 ?查詢字串；資源檔的原始檔是相對於 src/revamp/ 的路徑。
function normalizeModuleId(id) {
  const path = id.replace(/^\0/, '').split('?')[0]
  return isAbsolute(path) ? resolve(path) : resolve(revampRoot, path)
}

function isSameOrInside(path, dir) {
  const rel = relative(dir, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function readOutput(outDir) {
  const entries = await readdir(outDir, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  return Promise.all(files.map(async file => ({ file, content: await readFile(file) })))
}

function moduleScriptSources(html) {
  return [...html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)].map(match => match[1])
}

describe('新版網頁的建置產物', () => {
  let production
  let testBuild

  // 兩次建置依序跑，不同時跑兩份完整打包（避免 CPU 與記憶體尖峰加倍）。
  beforeAll(async () => {
    production = await build({ mode: 'production' })
    testBuild = await build({ mode: 'test', env: { PPT_BASE_PATH: '/' } })
  }, 120_000)

  afterAll(async () => {
    await Promise.all(outDirs.map(dir => rm(dir, { recursive: true, force: true })))
  })

  it('正式建置：入口頁在產物根目錄，網址路徑預設 /purr-purr-town/', async () => {
    const html = await readFile(join(production.dir, 'index.html'), 'utf8')
    const sources = moduleScriptSources(html)
    expect(sources.length).toBeGreaterThan(0)
    for (const src of sources) expect(src.startsWith('/purr-purr-town/assets/')).toBe(true)
  })

  it('正式建置：入口頁不向外部網址請求資源', async () => {
    const html = await readFile(join(production.dir, 'index.html'), 'utf8')
    expect(html).not.toMatch(/https?:\/\//)
  })

  it('正式建置：產物裡找不到測試入口', () => {
    expect(production.files.length).toBeGreaterThan(0)
    for (const { file, content } of production.files) {
      for (const marker of markers) {
        expect(content.includes(marker), `${file} 含有 ${marker}`).toBe(false)
      }
    }
  })

  it('示範帳號權杖與網址判斷只出現在測試建置', () => {
    for (const marker of ['fake-token-for-local-tests-only', 'v33-loading']) {
      expect(production.files.some(({ content }) => content.includes(marker)), marker).toBe(false)
      expect(testBuild.files.some(({ content }) => content.includes(marker)), marker).toBe(true)
    }
    const hook = join(testingDir, 'hooks', 'demo-class.js')
    expect(production.modules).not.toContain(hook)
    expect(testBuild.modules).toContain(hook)
  })

  it('正式建置：src/revamp/testing/ 底下的檔案一個都沒有進到產物（依建置的模組清單）', () => {
    expect(production.modules).toContain(join(revampRoot, 'main.jsx'))
    expect(production.modules.filter(id => isSameOrInside(id, testingDir))).toEqual([])
  })

  it('測試建置：模組清單收得到 src/revamp/testing/ 底下的檔案（對照組，避免上一項空過）', () => {
    expect(testBuild.modules).toContain(join(testingDir, 'install.js'))
  })

  it('正式與測試建置都包含學生點收主畫面及卡片', () => {
    for (const result of [production, testBuild]) {
      expect(result.modules).toContain(join(studentModeDir, 'StudentMode.jsx'))
      expect(result.files.some(({ content }) => content.includes('ppt-student-mode__card'))).toBe(true)
    }
  })

  it('正式建置：四個視窗各自保留獨立的動態匯入檔', async () => {
    const html = await readFile(join(production.dir, 'index.html'), 'utf8')
    const scripts = moduleScriptSources(html).map(source => source.split('/').at(-1))
    for (const name of ['Passport', 'Wealth', 'Comments', 'SquadManagement']) {
      const chunks = production.files.filter(({ file }) => new RegExp(`/assets/${name}-[\\w-]+\\.js$`).test(file))
      expect(chunks, name).toHaveLength(1)
      const chunk = relative(production.dir, chunks[0].file).split('/').at(-1)
      expect(scripts).not.toContain(chunk)
      expect(html).not.toContain(chunk)
      expect(production.files.some(({ content }) => content.includes(`import("./${chunk}")`)), chunk).toBe(true)
      expect(production.files.some(({ content }) => new RegExp(`(?:from|import)\\s*"\\./${chunk}"`).test(content.toString())), chunk).toBe(false)
    }
  })

  it('正式建置：五個可重試檔各有自己的雜湊網址，且只依賴入口與最多一張專屬樣式表', async () => {
    const manifest = JSON.parse(await readFile(join(production.dir, '.vite/manifest.json'), 'utf8'))
    const chunks = [
      'passport/Passport.jsx',
      'wealth/Wealth.jsx',
      'comments/Comments.jsx',
      'squad-management/SquadManagement.jsx',
      'export/exceljs.js',
    ]
    const entry = manifest['index.html']
    const files = chunks.map(id => manifest[id]?.file)
    expect(new Set(files).size).toBe(chunks.length)
    for (const id of chunks) {
      const chunk = manifest[id]
      expect(chunk, id).toMatchObject({ isDynamicEntry: true, file: /^assets\/.+-[\w-]+\.js$/ })
      expect(entry.dynamicImports, id).toContain(id)
      expect((chunk.imports ?? []).filter(key => key !== 'index.html'), id).toEqual([])
      const css = chunk.css ?? []
      expect(css.length, id).toBeLessThanOrEqual(1)
      for (const stylesheet of css) {
        expect(Object.entries(manifest)
          .filter(([, asset]) => asset.css?.includes(stylesheet))
          .map(([key]) => key), stylesheet).toEqual([id])
      }
    }

    const code = await readFile(join(production.dir, entry.file), 'utf8')
    for (const file of files) {
      const path = './' + relative('assets', file)
      expect(code.includes(`new URL("${path}",import.meta.url)`), `${file} 缺少重試網址`).toBe(true)
    }
  })

  it('測試建置：網址路徑依 PPT_BASE_PATH 改成 /', async () => {
    const html = await readFile(join(testBuild.dir, 'index.html'), 'utf8')
    const sources = moduleScriptSources(html)
    expect(sources.length).toBeGreaterThan(0)
    for (const src of sources) expect(src.startsWith('/assets/')).toBe(true)
  })

  it('測試建置：產物裡有測試入口（對照組，避免上一項空過）', () => {
    for (const marker of markers) {
      expect(testBuild.files.some(({ content }) => content.includes(marker)), marker).toBe(true)
    }
  })

  it('正式產物經登入選班、設定共用 PIN 與點收後退出，無示範或測試入口', async ({ skip }) => {
    if (!process.env.PPT_E2E_WEB_PORT || !process.env.PPT_BACKEND_ORIGIN) skip()
    const { web } = origins()
    const browser = await chromium.launch()
    try {
      const context = await browser.newContext({ timezoneId: 'Asia/Taipei' })
      const base = '/purr-purr-town/'
      const files = new Map(production.files.map(({ file, content }) => [relative(production.dir, file), content]))
      await context.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin !== web.origin || !url.pathname.startsWith(base)) return route.abort()
        const name = url.pathname.slice(base.length) || 'index.html'
        const body = files.get(name)
        if (!body) return route.abort()
        const extension = name.split('.').at(-1)
        const contentType = { js: 'text/javascript', css: 'text/css', html: 'text/html' }[extension]
        return route.fulfill({ body, ...(contentType && { contentType }) })
      })
      const student = '00000000-0000-4000-8000-000000000001'
      const task = '00000000-0000-4000-8000-000000000002'
      const calls = await intercept(context, async ({ route, path }) => {
        if (path.endsWith('/state')) {
          const date = '2026-12-02'
          const rows = [
            { entity: 'class', key: { class_id: active.class_id }, value: active.value },
            { entity: 'student', key: { student_id: student }, value: { name: '測試01', seat_number: 1, enrollment_status: 'enrolled' } },
            { entity: 'task', key: { task_id: task }, value: { title: '測試作業01', due_on: date, published_on: date, task_type: '作業' } },
            { entity: 'submission', key: { task_id: task, student_id: student }, value: { assignment_active: true, status: 'pending' } },
          ].map(row => ({ ...row, rev: 1 }))
          const stream = { items: [], next: null }
          await route.fulfill({ json: {
            class_seq: 1, rows, legacy_effects: [], payroll: [], agent_batches: [], operations: stream, transactions: stream,
          } })
          return true
        }
        if (path.endsWith('/ops')) {
          await route.abort()
          return true
        }
        return false
      })
      const page = await context.newPage()
      await page.clock.setFixedTime(new Date('2026-12-02T00:00:00.000Z'))
      for (const search of ['', '?demo=1&scenario=v33-error']) {
        await page.goto(web.origin + base + search)
        await button(page, '登入').waitFor()
        expect(await page.locator('.ppt-student-mode').count()).toBe(0)
        expect(await page.evaluate(key => Object.hasOwn(window, key), TEST_HOOK_GLOBAL)).toBe(false)
      }
      await signIn(page)
      await cardButton(page, active.value.alias).click()
      await button(page.locator('.ppt-map-topbar'), '進入小鎮').click({ timeout: 5000 })
      await button(page, '學生點收').click({ timeout: 5000 })
      const setup = page.getByRole('alertdialog', { name: '先設一組老師密碼' })
      await setup.getByLabel('老師密碼', { exact: true }).fill('2468')
      await setup.getByLabel('再輸入一次').fill('2468')
      await button(setup, '設好並進入').click()
      await page.getByRole('heading', { name: '學生點收' }).waitFor()
      expect(await page.locator('.ppt-app').count()).toBe(0)
      const studentCard = page.locator('[data-seat="1"]')
      await studentCard.click({ timeout: 5000 })
      await studentCard.filter({ hasText: '缺交，待送' }).waitFor()
      await button(page, '退出').click()
      const exit = page.getByRole('alertdialog', { name: '退出學生點收' })
      await exit.getByLabel('老師密碼', { exact: true }).fill('2468')
      await button(exit, '確認').click()
      await page.locator('[data-page="work"]').waitFor()
      expect(calls.filter(call => call.path.includes('/auth/')).map(call => call.path))
        .toEqual(['/api/v2/auth/login', '/api/v2/auth/pin'])
    } finally {
      await browser.close()
    }
  }, 30_000)

  it('正式產物的學生直記可取得正式收據並從村民卡開護照', async ({ skip }) => {
    if (!process.env.PPT_E2E_WEB_PORT || !process.env.PPT_BACKEND_ORIGIN) skip()
    const { web } = origins()
    const browser = await chromium.launch()
    try {
      const context = await browser.newContext({ timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 } })
      const base = '/purr-purr-town/'
      const files = new Map(production.files.map(({ file, content }) => [relative(production.dir, file), content]))
      await context.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin !== web.origin || !url.pathname.startsWith(base)) return route.abort()
        const name = url.pathname.slice(base.length) || 'index.html'
        const body = files.get(name)
        if (!body) return route.abort()
        const contentType = { js: 'text/javascript', css: 'text/css', html: 'text/html' }[name.split('.').at(-1)]
        return route.fulfill({ body, ...(contentType && { contentType }) })
      })
      const wire = await backend(context)
      const page = await context.newPage()
      await page.clock.setFixedTime(new Date('2026-12-02T00:00:00.000Z'))
      await page.goto(web.origin + base + '?demo=1')
      await signIn(page)
      await cardButton(page, active.value.alias).click()
      await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
      await startStudent(page)
      await record(page, 1)
      await stopStudent(page)
      const operation = wire.batches[0].ops[0]
      expect(operation).toMatchObject({ type: 'submission.set_status',
        payload: { task_id: taskId(1), status: 'missing' }, expect: { rev: 1 } })
      expect(wire.receipts.get(operation.op_id)).toMatchObject({ status: 'committed',
        changes: expect.arrayContaining([expect.objectContaining({ entity: 'submission', rev: 2 })]) })
      await villager(page, 1).click()
      await page.locator('[role="dialog"] .ppt-passport').waitFor()
      expect(await page.locator('[data-ppt-bell-slot], .ppt-plaza-tile--prop').count()).toBe(0)
      expect(wire.batches.flatMap(batch => batch.ops)).toEqual([operation])
      expect(await page.evaluate(key => Object.hasOwn(window, key), TEST_HOOK_GLOBAL)).toBe(false)
    } finally {
      await browser.close()
    }
  }, 30_000)

  const scenarios = ['v33-projection', 'v33-loading', 'v33-error']
  const v33Markers = [...scenarios, 'V33RenderFault']
  const v33Modules = ['demo/demo-v33.js', 'hooks/v33.js'].map(name => join(testingDir, name))

  it('正式建置：排除投影、載入、故障示範的字串與注入模組', () => {
    for (const marker of v33Markers) {
      for (const { file, content } of production.files) expect(content.includes(marker), file).toBe(false)
    }
    for (const module of v33Modules) expect(production.modules).not.toContain(module)
  })

  it('測試建置：包含三個情境字串及故障注入來源', () => {
    for (const marker of v33Markers) {
      expect(testBuild.files.some(({ content }) => content.includes(marker)), marker).toBe(true)
    }
    for (const module of v33Modules) expect(testBuild.modules).toContain(module)
  })

  it('正式產物實際載入相同查詢網址，三個示範與測試入口都保持停用', async () => {
    const { webOrigin } = readE2eSettings(process.env)
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage()
      const base = '/purr-purr-town/'
      const files = new Map(production.files.map(({ file, content }) => [relative(production.dir, file), content]))
      await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin !== webOrigin || !url.pathname.startsWith(base)) return route.abort()
        const name = url.pathname.slice(base.length) || 'index.html'
        const body = files.get(name)
        if (!body) return route.abort()
        const contentType = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html'
        return route.fulfill({ body, contentType })
      })
      for (const scenario of scenarios) {
        const search = '?demo=1&scenario=' + scenario
        await page.goto(webOrigin + base + search)
        const url = new URL(page.url())
        expect(url.hostname).toBe('127.0.0.1')
        expect(url.search).toBe(search)
        await page.locator('.ppt-app[data-app-status="ready"]').waitFor({ state: 'attached', timeout: 5000 })
        expect(await page.locator('[data-page], .ppt-site-error, .ppt-student-mode__card').count()).toBe(0)
        expect(await page.evaluate(key => Object.hasOwn(window, key), TEST_HOOK_GLOBAL)).toBe(false)
      }
    } finally {
      await browser.close()
    }
  }, 30_000)
})

describe('新版網頁的建置設定', () => {
  // 不帶 --outDir 時的輸出目錄。dist/ 是現行網頁的發佈目錄（npm run deploy 發佈它），
  // 新版的產物不能寫進去、不能是它的上層（建置前會清空輸出目錄），也不能就是它。
  it.each(['production', 'test'])('%s 模式預設的輸出目錄與現行網頁的 dist/ 互不重疊', mode => {
    const config = revampConfig({ command: 'build', mode, isSsrBuild: false, isPreview: false })
    const outDir = resolve(config.root ?? root, config.build?.outDir ?? 'dist')
    expect(isSameOrInside(outDir, distDir), `${outDir} 在 dist/ 裡面`).toBe(false)
    expect(isSameOrInside(distDir, outDir), `${outDir} 是 dist/ 的上層`).toBe(false)
  })

  // 正式建置與測試建置常在同一台機器上先後或同時跑，快取目錄分開才不會互相干擾。
  it('正式與測試建置用不同的快取目錄，且都不與現行網頁共用', () => {
    const cacheDirOf = mode => resolve(root, revampConfig({ command: 'build', mode, isSsrBuild: false, isPreview: false }).cacheDir)
    const production = cacheDirOf('production')
    const test = cacheDirOf('test')
    expect(production).not.toBe(test)
    expect(isSameOrInside(production, test) || isSameOrInside(test, production)).toBe(false)
    for (const dir of [production, test]) expect(dir).not.toBe(join(root, 'node_modules', '.vite'))
  })
})
