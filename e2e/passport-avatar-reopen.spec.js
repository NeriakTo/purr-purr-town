import process from 'node:process'
import { expect, test } from '@playwright/test'
import { button, DEMO_ROWS, DEMO_SCOPE, enter, FIRST, NOW, openCard, passport, queue, student, tab } from './passport-fixture.js'
import { storage } from './teacher-entry-fixture.js'

const origin = process.env.PPT_BACKEND_ORIGIN
const original = student(1, { name: '測試01', avatar: 'v2:cat' })
const otherStudent = student(2, { name: '測試02', avatar: 'v2:sheep' })
const authoritative = student(1, { name: '測試91', avatar: 'v2:fox' }, 3)
const avatar = (page, name) => page.locator('.ppt-plaza-card').filter({ hasText: name }).locator('img')
const choose = async (page, name) => {
  await button(passport(page), '更換頭像').click()
  await passport(page).getByRole('radio', { name: new RegExp('^' + name) }).click()
}

test('頭像拒收只撤原件，保留他人待送和最新姓名，老師重開才重存', async ({ page, context }) => {
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const firstRequest = Promise.withResolvers()
  const firstReceipt = Promise.withResolvers()
  const stop = Promise.withResolvers()
  const envelopeIds = []
  let rejected = false
  const roster = [...DEMO_ROWS.filter(row => row.entity !== 'student' ||
    ![FIRST, otherStudent.key.student_id].includes(row.key.student_id)), original, otherStudent]
  const rows = () => roster.map(row => rejected && row === original ? authoritative : row)
  await context.route('**/api/v2/**', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.endsWith('/read/classes')) {
      const row = roster.find(row => row.entity === 'class')
      return route.fulfill({ json: { server_time: NOW, classes: [{ ...row.key, class_seq: rejected ? 2 : 1,
        rev: row.rev, value: row.value, last_export_at: null }] } })
    }
    if (/\/read\/(state|changes)$/.test(url.pathname)) {
      const full = url.pathname.endsWith('/state')
      const empty = { items: [], next: null }
      return route.fulfill({ json: { server_time: NOW, class_seq: rejected ? 2 : 1, class_id: DEMO_SCOPE.classId,
        rows: full ? rows() : rejected ? [authoritative] : [],
        legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: empty, operations: empty } :
          { full: false, since_seq: route.request().postDataJSON().since_seq, transactions: [], operations: [] }),
      } })
    }
    if (!url.pathname.endsWith('/ops')) return route.abort()
    const { ops } = route.request().postDataJSON()
    envelopeIds.push(ops.map(op => op.op_id))
    if (envelopeIds.length > 1) {
      await stop.promise
      return route.abort()
    }
    const [op] = ops
    firstRequest.resolve(op)
    await firstReceipt.promise
    rejected = true
    return route.fulfill({ json: { class_seq: 2, server_time: NOW, receipts: [{
      op_id: op.op_id, status: 'rejected', code: 'STALE_STATE', warnings: [], replayed: false,
      committed_at: null, class_seq: null, changes: [],
      result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
      current: { rev: authoritative.rev, value: authoritative.value },
    }] } })
  })
  const second = await context.newPage()
  try {
    for (const tabPage of [page, second]) await enter(tabPage, { rows: [original, otherStudent], token: 'a'.repeat(64) })
    await openCard(page)
    await tab(page, '編輯資料').click()
    await choose(page, '浣熊')
    await button(passport(page), '儲存變更').click()
    const first = await firstRequest.promise
    await openCard(second, 2)
    await tab(second, '編輯資料').click()
    await choose(second, '貓(?: |$)')
    await button(passport(second), '儲存變更').click()
    await expect.poll(async () => (await queue(page)).pending.length).toBe(2)
    const [, kept] = (await queue(page)).pending
    await expect(avatar(page, '測試02')).not.toHaveAttribute('src', /sheep-40/)
    firstReceipt.resolve()
    await expect(passport(page).getByText('頭像 · 沒存成', { exact: false })).toBeVisible()
    await expect(avatar(page, '測試91')).toHaveAttribute('src', /fox-40/)
    expect((await queue(page)).attention).toMatchObject([{ op_id: first.op_id, code: 'STALE_STATE' }])
    expect((await queue(page)).pending).toMatchObject([{ op_id: kept.op_id, payload: kept.payload }])
    await expect(avatar(page, '測試02')).toHaveAttribute('src', new RegExp(kept.payload.avatar.slice(3) + '-40'))
    await button(passport(page), '重新編輯沒存成的變更').click()
    await expect(passport(page).getByRole('textbox', { name: '村民姓名' })).toHaveValue('測試91')
    await expect(passport(page).getByText('浣熊', { exact: true })).toBeVisible()
    expect((await queue(page)).pending.map(op => op.op_id)).toEqual([kept.op_id])
    await button(passport(page), '儲存變更').click()
    await expect.poll(async () => (await queue(page)).pending.length).toBe(2)
    const [, retried] = (await queue(page)).pending
    expect(retried.op_id).not.toBe(first.op_id)
    expect(retried).toMatchObject({ expect: { rev: 3 }, type: first.type })
    expect(retried.payload).toEqual(first.payload)
    expect(envelopeIds.flat().filter(id => id === first.op_id)).toEqual([first.op_id])
  } finally {
    firstReceipt.resolve()
    stop.resolve()
  }
})

test('護照只在展開後載入圖庫，雙頁封存漏通知仍擋下舊表單', async ({ page, context }) => {
  const images = new Set()
  const requests = []
  await page.route('**/api/v2/**', route => { requests.push(route.request().url()); return route.abort() })
  page.on('request', request => {
    const name = new URL(request.url()).pathname.match(/\/assets\/([a-z_]+)-(?:40|80)-[^/]+\.webp$/)
    if (name) images.add(name[1])
  })
  const other = await context.newPage()
  await enter(other, { rows: [original] })
  await enter(page, { rows: [original] })
  await openCard(page)
  await tab(page, '編輯資料').click()
  await expect(passport(page).getByRole('radiogroup', { name: '選擇頭像' })).toHaveCount(0)
  await expect(passport(page).locator('img').first()).toHaveAttribute('src', /cat-40/)
  const visibleRoster = new Set(DEMO_ROWS.filter(row => row.entity === 'student').map(row => row.value.avatar.slice(3)))
  expect([...images].every(key => visibleRoster.has(key))).toBe(true)
  expect(images.has('raccoon')).toBe(false)
  await choose(page, '浣熊')
  await expect.poll(() => images.has('raccoon')).toBe(true)
  const key = [DEMO_SCOPE.accountId, DEMO_SCOPE.classId]
  const state = await storage(other, 'classState', 'get', key)
  await storage(other, 'classState', 'put', undefined, {
    ...state, classSummary: { ...state.classSummary, status: 'archived' }, classSummaryRev: 10,
  })
  const save = button(passport(page), '儲存變更')
  await expect(save).toBeEnabled()
  await save.click()
  await expect(passport(page).getByRole('alert')).toHaveText('這個班已封存，不能再記')
  expect((await queue(page)).pending).toEqual([])
  expect(requests).toEqual([])
  await button(passport(page), '取消選圖').click()
  await expect(passport(page).getByRole('radiogroup', { name: '選擇頭像' })).toHaveCount(0)
})
