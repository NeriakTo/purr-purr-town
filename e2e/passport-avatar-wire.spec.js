import { revealWorkFunctions } from './work-menu-fixture.js'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { button, DAY, DEMO_ROWS, DEMO_SCOPE, enter, FIRST, NOW, openCard, passport, queue, student, submission, tab, task } from './passport-fixture.js'
import { cardButton, storage } from './teacher-entry-fixture.js'

const origin = process.env.PPT_BACKEND_ORIGIN
const token = 'a'.repeat(64)
const prior = student(1, { name: '測試01', avatar: 'v2:cat' })
const truth = student(1, { name: '測試01', avatar: 'v2:fox' }, 3)
const taskId = 'test-avatar-task'
const assignments = [task(taskId, '測試作業01', DAY), submission(taskId, 'on_time')]
const card = page => page.locator('.ppt-plaza-card').filter({ hasText: '測試01' })
const avatar = page => card(page).locator('img')
const edit = async page => {
  await openCard(page)
  await tab(page, '編輯資料').click()
}
const choose = async (page, text) => {
  await button(passport(page), '更換頭像').click()
  await passport(page).getByRole('radio', { name: new RegExp('^' + text) }).click()
}

for (const { title, rejected, clearOrder } of [
  { title: '頭像草稿、暫列與成立後重整維持' },
  { title: '頭像草稿、暫列與拒收後護照已關仍補讀', rejected: true },
  { title: '頭像成立收據晚於清除，重選班才讀回權威頭像', clearOrder: 'submit' },
  { title: '頭像拒收先結案，補讀晚於清除只在重選班讀回', rejected: true, clearOrder: 'read' },
]) {
  test(title, async ({ page, context }) => {
    expect(new URL(origin).hostname).toBe('127.0.0.1')
    const sent = Promise.withResolvers()
    const release = Promise.withResolvers()
    const reply = Promise.withResolvers()
    const reading = Promise.withResolvers()
    const releaseRead = Promise.withResolvers()
    const lateRead = Promise.withResolvers()
    const read = []
    const envelopes = []
    let settled = false
    let offline = false
    const patch = rejected ? truth : { ...prior, rev: 3, value: { ...prior.value, avatar: 'v2:raccoon' } }
    await context.route('**/api/v2/**', async route => {
      const target = new URL(route.request().url())
      if (target.origin !== origin) return route.abort()
      if (offline) return route.abort('internetdisconnected')
      if (target.pathname.endsWith('/read/classes')) {
        const row = DEMO_ROWS.find(row => row.entity === 'class')
        return route.fulfill({ json: { server_time: NOW, classes: [{ ...row.key, class_seq: settled ? 2 : 1,
          rev: row.rev, value: row.value, last_export_at: null }] } })
      }
      if (/\/read\/(state|changes)$/.test(target.pathname)) {
        read.push(target.pathname)
        const full = target.pathname.endsWith('/state')
        const held = clearOrder === 'read' && settled && !full
        if (held) {
          reading.resolve()
          await releaseRead.promise
        }
        const answer = { server_time: NOW, class_seq: settled ? 2 : 1, class_id: DEMO_SCOPE.classId,
          rows: full ? [...DEMO_ROWS.filter(row => row.key.student_id !== FIRST || row.entity !== 'student'), ...assignments,
            settled ? patch : prior] : settled ? [patch] : [],
          legacy_effects: [], payroll: [], agent_batches: [] }
        const empty = { items: [], next: null }
        try {
          await route.fulfill({ json: { ...answer, ...(full ? { transactions: empty, operations: empty } :
            { full: false, since_seq: route.request().postDataJSON().since_seq, transactions: [], operations: [] }) } })
        } finally {
          if (held) lateRead.resolve()
        }
        return
      }
      if (!target.pathname.endsWith('/ops')) return route.abort()
      const envelope = route.request().postDataJSON()
      envelopes.push(envelope)
      const [op] = envelope.ops
      sent.resolve(op)
      await release.promise
      const result = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
      const response = { op_id: op.op_id, replayed: false, warnings: [], result,
        status: rejected ? 'rejected' : 'committed', code: rejected ? 'STALE_STATE' : 'OK',
        committed_at: rejected ? null : NOW, class_seq: rejected ? null : 2,
        changes: rejected ? [] : [{ ...patch, value: { avatar: 'v2:raccoon' }, prev_rev: 2, last_op_id: op.op_id }],
        ...(rejected && { current: { rev: patch.rev, value: patch.value } }),
      }
      settled = true
      try {
        await route.fulfill({ json: { receipts: [response], class_seq: 2, server_time: NOW } })
      } finally {
        reply.resolve()
      }
    })
    try {
      await enter(page, { rows: [prior, ...assignments], token })
      await expect(avatar(page)).toHaveAttribute('src', /cat-40/)
      await edit(page)
      const requestsWhileOffline = envelopes.length
      if (!rejected && !clearOrder) {
        offline = true
        await page.route('**/assets/*.webp', image => image.abort())
        await context.setOffline(true)
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
          window.dispatchEvent(new Event('offline'))
        })
      }
      await choose(page, '浣熊')
      await expect(avatar(page)).toHaveAttribute('src', /cat-40/)
      await button(passport(page), '儲存變更').click()
      await expect(passport(page).getByText('頭像 · 待送')).toBeVisible()
      const [pending] = (await queue(page)).pending
      if (!rejected && !clearOrder) {
        expect(envelopes).toHaveLength(requestsWhileOffline)
        await page.unroute('**/assets/*.webp')
        offline = false
        await context.setOffline(false)
        await page.evaluate(() => {
          Reflect.deleteProperty(navigator, 'onLine')
          window.dispatchEvent(new Event('online'))
        })
      }
      const op = await sent.promise
      expect(op.op_id).toBe(pending.op_id)
      expect(op).toMatchObject({ type: 'student.update_profile', expect: { rev: 2 } })
      expect(op.payload).toEqual({ student_id: FIRST, avatar: 'v2:raccoon' })
      await expect(passport(page).getByText('頭像 · 待送')).toBeVisible()
      if (clearOrder) {
        await button(passport(page), '關閉').click()
        if (clearOrder === 'read') {
          release.resolve()
          await reading.promise
          expect((await queue(page)).attention).toMatchObject([{ op_id: op.op_id, code: 'STALE_STATE' }])
        }
        await revealWorkFunctions(page)
        await button(page.locator('.ppt-work-topbar'), '村莊設定').click()
        await button(page.getByRole('tabpanel', { name: '一般設定' }), '清除此班級本地資料').click()
        await button(page.getByRole('alertdialog'), '清除').click()
        const classes = page.getByRole('heading', { name: '選擇村莊' })
        await expect(classes).toBeFocused()
        const previousReads = read.length
        release.resolve()
        releaseRead.resolve()
        await (clearOrder === 'read' ? lateRead.promise : reply.promise)
        await page.evaluate(() => window.__pptTest.v33.refresh())
        for (const table of ['confirmedRows', 'queuedOps', 'queuedTargets', 'needsAttention']) {
          expect(await storage(page, table, 'getAll')).toEqual([])
        }
        await expect(classes).toBeFocused()
        expect(read).toHaveLength(previousReads)
        expect(envelopes).toHaveLength(1)
        await cardButton(page, '測試班').click()
        await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
        await expect(avatar(page)).toHaveAttribute('src', rejected ? /fox-40/ : /raccoon-40/)
        expect((await storage(page, 'classState', 'get', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId])).clearGeneration).toBe(1)
        expect(envelopes).toHaveLength(1)
        return
      }
      if (rejected) {
        await expect(avatar(page)).toHaveAttribute('src', /raccoon-40/)
        await expect(passport(page).locator('.ppt-passport-identity img')).toHaveAttribute('src', /raccoon-40/)
        await button(passport(page), '關閉').click()
        await page.evaluate(taskId => window.__pptTest.checkinResult.show({ taskId, title: '測試作業01' }), taskId)
        await expect(card(page)).toHaveClass(/ppt-plaza-card--result/)
        await expect(avatar(page)).toHaveAttribute('src', /raccoon-40/)
      } else {
        await expect(card(page)).toHaveAccessibleName(/，待送(?:，|$)/)
        await page.evaluate(() => window.__pptTest.studentMode.enter())
        await expect(page.locator('.ppt-student-mode [data-seat="1"] img')).toHaveAttribute('src', /cat-40/)
      }
      const readsBefore = read.length
      release.resolve()
      if (rejected) {
        await expect(avatar(page)).toHaveAttribute('src', /fox-40/)
        await expect.poll(() => read.length).toBeGreaterThan(readsBefore)
        expect((await queue(page)).attention).toMatchObject([{ op_id: op.op_id, code: 'STALE_STATE' }])
      } else {
        await expect(page.locator('.ppt-student-mode [data-seat="1"] img')).toHaveAttribute('src', /raccoon-40/)
        await page.evaluate(() => window.__pptTest.studentMode.leave())
        await expect.poll(async () => (await storage(page, 'confirmedRows', 'getAll')).find(row =>
          row.entity === 'student' && row.key.student_id === FIRST)?.last_op_id).toBe(op.op_id)
        await page.reload()
        const village = cardButton(page, DEMO_ROWS.find(row => row.entity === 'class').value.name)
        await village.click()
        await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
        await expect(avatar(page)).toHaveAttribute('src', /raccoon-40/)
      }
      expect((await queue(page)).pending).toEqual([])
      expect(envelopes).toHaveLength(1)
      const row = (await storage(page, 'confirmedRows', 'getAll')).find(row => row.entity === 'student' && row.key.student_id === FIRST)
      expect(row.value.avatar).toBe(patch.value.avatar)
    } finally {
      release.resolve()
      releaseRead.resolve()
    }
  })
}
