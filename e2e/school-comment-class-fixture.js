import process from 'node:process'
import { expect } from '@playwright/test'
import { DEMO_ROWS, DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'

export const schoolKey = 'schoolCommentClass'
export const otherScope = { ...DEMO_SCOPE, classId: '測試乙班' }
export const settings = page => page.getByRole('dialog', { name: '村莊設定', exact: true })
export const button = (root, name) => root.getByRole('button', { name, exact: true })
const address = row => JSON.stringify([row.entity, row.key])
const initial = [{ entity: 'setting', key: { key: schoolKey }, rev: 1, value: { value: { grade: 6, classNum: 30 } } }]
const otherRows = DEMO_ROWS.map(row => row.entity === 'class' ? {
  ...row, key: { class_id: otherScope.classId }, value: { ...row.value, name: '測試乙班' },
} : row).concat(initial)

export async function enterSettingsClass(page, width) {
  const web = new URL('http://127.0.0.1:' + process.env.PPT_E2E_WEB_PORT)
  const api = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(web.hostname).toBe('127.0.0.1')
  expect(api.hostname).toBe('127.0.0.1')
  const now = '2026-12-01T00:00:00Z'
  const requests = []
  const classes = new Map([[DEMO_SCOPE.classId, DEMO_ROWS], [otherScope.classId, otherRows]]
    .map(([id, rows]) => [id, { seq: 2, rows: new Map(rows.map(row => [address(row), row])) }]))
  await page.context().route(api.origin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: now, ...json } })
    if (path.endsWith('/read/classes')) return send({ classes: [] })
    const data = classes.get(body?.class_id)
    if (!data) return route.abort()
    if (/\/read\/(state|changes)$/.test(path)) {
      const full = path.endsWith('/state')
      return send({ class_seq: data.seq, rows: [...data.rows.values()], legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, transactions: [], operations: [] }) })
    }
    if (!path.endsWith('/ops')) return route.abort()
    requests.push(...body.ops.map(op => ({ ...op, classId: body.class_id })))
    const receipts = body.ops.map(op => {
      const isSetting = op.type === 'setting.set'
      const key = isSetting ? { key: op.payload.key } : { class_id: body.class_id }
      const entity = isSetting ? 'setting' : 'class'
      const previous = data.rows.get(address({ entity, key }))
      const value = isSetting ? { value: op.payload.value } : { ...previous.value, ...op.payload }
      const row = { entity, key, value, rev: (previous?.rev ?? 0) + 1, last_op_id: op.op_id }
      data.rows.set(address(row), row)
      return { op_id: op.op_id, status: 'committed', code: 'OK', replayed: false, warnings: [], class_seq: ++data.seq, committed_at: now,
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        changes: [{ ...row, prev_rev: previous?.rev ?? 0, prev_value: previous?.value ?? null }] }
    })
    return send({ receipts, class_seq: data.seq })
  })
  await page.setViewportSize({ width, height: width === 390 ? 844 : 820 })
  await page.clock.setFixedTime(new Date(now))
  await page.goto(web.origin + '/')
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(async ({ current, neighbor, demoRows, neighborRows }) => {
    await window.__pptTest.demoClass.enter()
    await window.__pptTest.board.loadConfirmed({ scope: current, rows: demoRows, class_seq: 2, token: 'a'.repeat(64) })
    await window.__pptTest.board.loadConfirmed({ scope: neighbor, rows: neighborRows, class_seq: 2 })
    window.__pptTest.shell.navigate('work')
  }, { current: DEMO_SCOPE, neighbor: otherScope, demoRows: DEMO_ROWS, neighborRows: otherRows })
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  return requests
}

export async function openSettings(page) {
  await revealWorkFunctions(page)
  await button(page, '村莊設定').first().click()
  const dialog = settings(page)
  await expect(dialog.getByRole('heading', { name: '村莊基本資訊' })).toBeVisible()
  return dialog
}
import { revealWorkFunctions } from './work-menu-fixture.js'
