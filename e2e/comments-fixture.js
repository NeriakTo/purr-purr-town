import process from 'node:process'
import { expect } from '@playwright/test'
import { DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const now = '2026-12-01T00:00:00Z'
export const semester = '114-2'
export const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
export const dialogOf = page => page.getByRole('dialog', { name: '評語助手', exact: true })
export const entryOf = page => page.locator('.ppt-work-topbar [data-ppt-function="comments"]' +
  (page.viewportSize()?.width === 390 ? ':visible' : ''))
export const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
export const commentRow = (seat, value, term = semester, rev = 1) => ({
  entity: 'comment', key: { student_id: studentIdOf(seat), semester: term }, rev,
  value: { observation: '', motto: '', comment: '', comment_locked: false, motto_locked: false, generation_status: 'idle', ...value },
})
const termRow = { entity: 'setting', key: { key: 'currentSemester' }, rev: 1, value: { value: semester } }
const address = row => JSON.stringify([row.entity, row.key])

export async function enter(page, { width = 1180, demo = false, connected = false, comments = [], generation = false } = {}) {
  const web = new URL('http://127.0.0.1:' + process.env.PPT_E2E_WEB_PORT)
  const api = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(web.hostname).toBe('127.0.0.1')
  expect(api.hostname).toBe('127.0.0.1')
  const rows = new Map([...DEMO_ROWS, termRow, ...comments].map(row => [address(row), row]))
  const requests = []
  const reads = []
  const stream = []
  let seq = 2
  let rejectNext
  let disconnected = false
  const store = row => { rows.set(address(row), row); return row }
  await page.context().route(api.origin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: now, ...json } })
    if (disconnected) return route.abort()
    if (path.endsWith('/read/classes')) return send({ classes: [] })
    if (/\/read\/(state|changes)$/.test(path)) {
      reads.push(body)
      const full = path.endsWith('/state')
      return send({ class_id: body.class_id, class_seq: seq, rows: [...rows.values()], legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: stream, next: null } }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: stream.filter(op => op.class_seq > body.since_seq) }) })
    }
    if (!path.endsWith('/ops')) return route.abort()
    requests.push(...body.ops)
    const receipts = body.ops.map(op => {
      const { student_id, semester, ...fields } = op.payload
      const key = { student_id, semester }
      const previous = rows.get(address({ entity: 'comment', key }))
      const current = { rev: previous?.rev ?? 0, value: previous?.value ?? null }
      const code = rejectNext ?? 'OK'
      rejectNext = undefined
      const denied = code !== 'OK'
      const receipt = { op_id: op.op_id, replayed: false, status: denied ? 'rejected' : 'committed', code, warnings: [],
        changes: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        class_seq: denied ? null : ++seq, committed_at: denied ? null : now }
      if (denied) return { ...receipt, current }
      const value = { ...previous?.value, ...fields }
      if (op.type === 'comment.request_generation') value.generation_status = 'generating'
      const row = store({ entity: 'comment', key, rev: current.rev + 1, last_op_id: op.op_id, value })
      stream.push({ op_id: op.op_id, type: op.type, actor_kind: 'teacher', class_seq: seq, payload: op.payload })
      receipt.changes.push({ ...row, prev_rev: current.rev, prev_value: current.value })
      return receipt
    })
    return send({ receipts, class_seq: seq })
  })
  await page.clock.install({ time: new Date(now) })
  await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1440 ? 900 : 820 })
  await page.goto(demo ? './?demo=1&scenario=comments' : './')
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  if (generation) await page.evaluate(() => window.__pptTest.commentGeneration.enable())
  if (!demo) {
    await page.evaluate(async ({ connected, rows }) => {
      await window.__pptTest.demoClass.enter()
      await window.__pptTest.board.loadConfirmed({ rows, class_seq: 2, ...(connected ? { token: 'a'.repeat(64) } : {}) })
    }, { connected, rows: [...rows.values()] })
  }
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  return {
    requests, reads,
    reject: code => { rejectNext = code },
    offline: on => { disconnected = on },
    updateFromAnotherDevice(type, seat, fields) {
      const entity = type === 'comment_assessment.save' ? 'comment_assessment' : 'comment'
      const key = { student_id: studentIdOf(seat), semester }
      const previous = rows.get(address({ entity, key }))
      const op_id = crypto.randomUUID()
      const row = store({ entity, key, rev: (previous?.rev ?? 0) + 1, last_op_id: op_id, value: { ...previous?.value, ...fields } })
      stream.push({ op_id, type, actor_kind: 'teacher', class_seq: ++seq, payload: { ...key, ...fields } })
      return row
    },
    finish(request, fields, { asSuggestion = false } = {}) {
      const key = request.payload
      const previous = rows.get(address({ entity: 'comment', key }))
      const op_id = crypto.randomUUID()
      const { error, ...generated } = fields
      const result = asSuggestion ? { suggestion: { ...generated, request_op_id: request.op_id } } : generated
      const value = { ...previous.value, ...result, generation_status: error ? 'failed' : 'idle', generation_error: error ?? null }
      store({ ...previous, value, rev: previous.rev + 1, last_op_id: op_id })
      stream.push({ op_id, type: 'comment.apply_generated', actor_kind: 'system', class_seq: ++seq,
        payload: { ...key, request_op_id: request.op_id, ...(error ? { error } : generated) } })
    },
  }
}

export async function clickCommentEntry(page) {
  await revealWorkFunctions(page)
  await entryOf(page).click()
}

export async function open(page) {
  await clickCommentEntry(page)
  const dialog = dialogOf(page)
  await expect(dialog.getByRole('combobox', { name: '學期', exact: true })).toBeVisible({ timeout: 3000 })
  return dialog
}

export async function expand(root, student = '測試01') {
  await button(root, new RegExp(student)).click()
  await expect(root.getByLabel('觀察紀錄', { exact: true })).toBeVisible()
}

export async function shot(page, root, name) {
  const width = page.viewportSize().width
  const sizes = await root.evaluate(node => {
    const visible = element => element.getClientRects().length > 0 && !element.closest('[inert]')
    const controls = [...node.querySelectorAll('button:not(:disabled),select:not(:disabled),textarea:not(:disabled),input:not(:disabled)')].filter(visible)
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    const fonts = []
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (text.textContent.trim() && visible(text.parentElement)) fonts.push(parseFloat(getComputedStyle(text.parentElement).fontSize))
    }
    return { width: Math.min(...controls.map(item => item.getBoundingClientRect().width)),
      height: Math.min(...controls.map(item => item.getBoundingClientRect().height)), font: Math.min(...fonts),
      overflow: Math.max(...[document.documentElement, node, ...node.querySelectorAll('[data-comments-scroll]')].map(item => item.scrollWidth - item.clientWidth)) }
  })
  expect(sizes.width).toBeGreaterThanOrEqual(44)
  expect(sizes.height).toBeGreaterThanOrEqual(44)
  expect(sizes.font).toBeGreaterThanOrEqual(12)
  expect(sizes.overflow).toBe(0)
  if (process.env.PPT_COMMENTS_SHOT_DIR) {
    console.info('評語截圖量測', JSON.stringify({ width, name, ...sizes, viewport: width }))
    const path = process.env.PPT_COMMENTS_SHOT_DIR + '/' + width + '-' + name
    await page.screenshot({ path: path + '.png', animations: 'disabled' })
    if ((width === 1180 && ['展開', '編輯中', '建議稿'].includes(name)) || (width === 390 && name === '建議稿')) {
      const viewport = page.viewportSize()
      const style = await page.addStyleTag({ content: `
        .ppt-dialog:has(> .ppt-dialog__body > .ppt-comments) { height: auto; max-height: none; margin-inline: auto; }
        .ppt-dialog__body:has(> .ppt-comments), .ppt-comments__scroll { overflow: visible; }
        .ppt-dialog-backdrop:has(.ppt-comments) { position: absolute; bottom: auto; display: block; }
      ` })
      try {
        const height = await root.evaluate(element => element.scrollHeight)
        await page.setViewportSize({ width, height: Math.max(height + 48, viewport.height) })
        await root.screenshot({ path: path + '-視窗全部內容.png', animations: 'disabled' })
      } finally {
        await style.evaluate(element => element.remove())
        await page.setViewportSize(viewport)
      }
    }
  }
}
import { revealWorkFunctions } from './work-menu-fixture.js'
