import process from 'node:process'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { expect, test } from '@playwright/test'
import { revealWorkFunctions } from './work-menu-fixture.js'

async function enter(page) {
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
}

test('正式入口打開 W10，從列表進編輯再返回並還焦', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  await enter(page)
  await revealWorkFunctions(page)
  const entry = page.getByRole('button', { name: '小隊管理', exact: true })
  await entry.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '小隊管理' })
  await expect(dialog).toBeVisible()
  const card = dialog.getByRole('button', { name: /A 小隊/ })
  await expect(card).toBeVisible({ timeout: 3000 })
  await expect(dialog.getByRole('heading', { name: '待分配村民 1 人', exact: true })).toBeVisible()
  await expect(dialog.getByText('點選小隊卡片進行編輯', { exact: true })).toHaveCount(0)
  await card.click()
  await expect(dialog.getByText('正在編輯：A 小隊')).toBeVisible()
  const name = dialog.getByLabel('小隊名稱')
  await expect(name).toBeFocused()
  await expect(dialog.getByText('寫座號，不寫姓名或綽號', { exact: true })).toHaveCount(0)
  await expect(name).not.toHaveAttribute('aria-describedby')
  await dialog.getByRole('button', { name: '返回列表' }).click()
  await expect(card).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '更多功能', exact: true })).toBeFocused()
})

const button = (root, name) => root.getByRole('button', { name, exact: true })
const mainDialog = page => page.getByRole('dialog', { name: '小隊管理', exact: true })
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const seatRow = (rows, seat) => rows.find(row => row.key.student_id === studentIdOf(seat))
const save = root => button(root, '儲存變更')
const showWire = process.env.PPT_BACKEND_ORIGIN

async function controlledServer(context, { rejects = [] } = {}) {
  const origin = new URL(showWire)
  expect(origin.hostname).toBe('127.0.0.1')
  const now = new Date().toISOString()
  const rows = new Map(DEMO_ROWS.map(row => [JSON.stringify([row.entity, row.key]), row]))
  const requests = []
  const batches = []
  let nextClassSeq = 1
  let release = null
  let unavailable = false
  let reads = 0
  const done = { noop: false, transactions: [], effects_added: [], effects_reversed: [] }
  const change = (entity, key, value, op) => {
    const id = JSON.stringify([entity, key])
    const previous = rows.get(id)
    const row = { entity, key, rev: (previous?.rev ?? 0) + 1, value: { ...previous?.value, ...value } }
    rows.set(id, row)
    return { ...row, prev_rev: previous?.rev ?? 0, prev_value: previous?.value ?? null, last_op_id: op.op_id }
  }

  const makeReceipt = op => {
    const reject = rejects.includes(op.type)
    const receipt = {
      op_id: op.op_id, replayed: false, status: reject ? 'rejected' : 'committed',
      code: reject ? 'STALE_STATE' : 'OK', warning: null, warnings: [], changes: [], result: done,
      class_seq: reject ? null : ++nextClassSeq, committed_at: reject ? null : now,
    }
    if (reject) return receipt
    const { group_key, name, leader_student_id } = op.payload
    if (op.type === 'group.assign_students') {
      receipt.changes = op.payload.items.map(item => change('student', { student_id: item.student_id },
        { group_key: item.group_key === 'unassigned' ? null : item.group_key }, op))
    } else {
      receipt.changes = [change('group', { group_key }, {
        name, ...(leader_student_id === undefined ? {} : { leader_student_id }),
      }, op)]
    }
    return receipt
  }

  await context.route(`${origin.origin}/api/v2/**`, async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const send = json => route.fulfill({ json: { server_time: now, ...json } })
    if (path.endsWith('/read/classes')) return send({ classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      ++reads
      const full = path.endsWith('/state')
      return send({ class_id: body.class_id, class_seq: nextClassSeq, rows: [...rows.values()],
        legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }),
      })
    }
    if (!path.endsWith('/ops') || unavailable) return route.abort()
    batches.push(body)
    requests.push(...body.ops)
    if (release) await release
    const receipts = body.ops.map(makeReceipt)
    return send({ receipts, class_seq: nextClassSeq })
  })

  return {
    requests, batches, reads: () => reads, setOffline: value => { unavailable = value },
    pause() {
      let resolve
      release = new Promise(ready => { resolve = ready })
      return () => { release = null; resolve() }
    },
  }
}

async function enterConnected(page) {
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.squadManagement))
  await page.evaluate(async () => {
    await window.__pptTest.demoClass.enter()
    await window.__pptTest.board.loadConfirmed({ rows: [], token: 'a'.repeat(64) })
    window.__pptTest.shell.navigate('work')
  })
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
}

async function openConnected(page) {
  await revealWorkFunctions(page)
  await button(page, '小隊管理').click()
  await expect(mainDialog(page).getByRole('button', { name: /A 小隊/ })).toBeVisible()
  return mainDialog(page)
}

async function editA(dialog) {
  await dialog.getByRole('button', { name: /小隊.*位成員/ }).first().click()
}

test.describe('小隊管理受控接線', () => {
  test.use({ viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce' })

  for (const [label, rejects] of [
    ['兩筆都成立', []],
    ['兩筆都拒絕', ['group.assign_students', 'group.save']],
    ['分配拒絕、名稱與組長成立', ['group.assign_students']],
    ['名稱與組長拒絕、分配成立', ['group.save']],
  ]) {
    test(label + '，只撤被拒投影且不補發', async ({ page, context }) => {
      const server = await controlledServer(context, { rejects })
      const release = server.pause()
      await enterConnected(page)
      const reads = server.reads()
      const dialog = await openConnected(page)
      await editA(dialog)
      await dialog.getByLabel('小隊名稱').fill('測試新隊名')
      await button(dialog, '移出小隊 測試01').click()
      await expect(dialog.getByLabel('組長')).toHaveValue('')
      await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
      await save(dialog).click()
      await expect.poll(() => server.requests.length).toBe(2)
      const [assignment, metadata] = server.requests
      expect(assignment).toMatchObject({
        type: 'group.assign_students', payload: { items: [{ student_id: studentIdOf(1), group_key: 'unassigned', expect: { rev: 1 } }] },
      })
      expect(assignment).not.toHaveProperty('expect')
      expect(metadata).toMatchObject({
        type: 'group.save', payload: { group_key: 'A', name: '測試新隊名', leader_student_id: null },
        expect: { rev: 1 }, client_seq: assignment.client_seq + 1,
      })
      expect(server.batches).toMatchObject([{ batch_id: assignment.op_id, ops: [assignment, metadata] }])
      await expect(dialog.getByText('待送', { exact: true })).toBeVisible()
      await expect(dialog.getByRole('button', { name: /測試新隊名.*3 位成員/ })).toBeVisible()
      release()
      await expect.poll(async () => (await inspect(page)).queue.length).toBe(0)
      const result = await inspect(page)
      expect(result.attention.map(detail => detail.operation.type).sort()).toEqual([...rejects].sort())
      expect(seatRow(result.rows.filter(row => row.entity === 'student'), 1).value.group_key)
        .toBe(rejects.includes(assignment.type) ? 'A' : null)
      const name = rejects.includes(metadata.type) ? 'A 小隊' : '測試新隊名'
      const count = rejects.includes(assignment.type) ? 4 : 3
      const card = dialog.getByRole('button', { name: new RegExp(name + '.*' + count + ' 位成員') })
      await expect(card).toBeVisible()
      if (rejects.length) {
        await expect(dialog.getByRole('alert')).toHaveText('有小隊變更沒送成。')
        await expect.poll(server.reads).toBeGreaterThan(reads)
      } else {
        await expect(dialog.getByRole('alert')).toHaveCount(0)
      }
      await card.click()
      await expect(dialog.getByLabel('組長')).toHaveValue(rejects.length === 2 ? studentIdOf(1) : '')
      await expect(dialog.getByText('待送', { exact: true })).toHaveCount(0)
      expect(server.requests).toHaveLength(2)
      await page.keyboard.press('Escape')
      if (rejects.length) {
        await page.locator('[data-banner="issue"]').getByRole('button', { name: '查看' }).click()
        const detail = page.getByRole('dialog', { name: '連線與待送' })
        await expect(detail.locator('.ppt-delivery-details')).toHaveText(rejects.map(type =>
          new RegExp((type === assignment.type ? '小隊分配' : '小隊名稱與組長') + '[\\s\\S]*小隊資料有更新，請回小隊管理確認')), { useInnerText: true })
      }
    })
  }

  test('另一分頁已改同列時先重看，只保留沒有衝突的草稿', async ({ page, context }) => {
    const server = await controlledServer(context)
    await enterConnected(page)
    const dialog = await openConnected(page)
    await editA(dialog)
    await dialog.getByLabel('小隊名稱').fill('測試舊草稿')
    await button(dialog, '移出小隊 測試02').click()
    const other = await context.newPage()
    await other.goto('./')
    await other.waitForFunction(() => Boolean(window.__pptTest?.board))
    await other.evaluate(({ scope, row }) => window.__pptTest.board.loadConfirmed({ scope, rows: [row] }), {
      scope: DEMO_SCOPE,
      row: { entity: 'group', key: { group_key: 'A' }, rev: 2, value: { name: '測試他機隊名', leader_student_id: studentIdOf(1) } },
    })
    await save(dialog).click()
    await expect(dialog.getByRole('alert')).toHaveText('小隊資料有更新，請確認後再儲存。')
    await expect(dialog.getByLabel('小隊名稱')).toHaveValue('測試他機隊名')
    await expect(button(dialog, '移出小隊 測試02')).toHaveCount(0)
    expect(server.requests).toEqual([])
    await save(dialog).click()
    await expect.poll(() => server.requests.length).toBe(1)
    expect(server.requests[0]).toMatchObject({ type: 'group.assign_students', payload: {
      items: [{ student_id: studentIdOf(2), expect: { rev: 1 }, group_key: 'unassigned' }],
    } })
  })

  test('斷線儲存與重載保留原待送，重連續送原編號和內容', async ({ page, context }) => {
    const server = await controlledServer(context)
    await enterConnected(page)
    await expect.poll(server.reads).toBeGreaterThan(0)
    const dialog = await openConnected(page)
    await editA(dialog)
    await context.setOffline(true)
    server.setOffline(true)
    await dialog.getByRole('checkbox', { name: /測試25/ }).check()
    await button(dialog, '移入 A 小隊（1 人）').click()
    await save(dialog).click()
    await expect(dialog.getByText('待送', { exact: true })).toBeVisible()
    const before = (await inspect(page)).queue
    expect(before).toHaveLength(1)
    expect(before[0]).toMatchObject({ type: 'group.assign_students', payload: {
      items: [{ student_id: studentIdOf(25), expect: { rev: 1 }, group_key: 'A' }],
    } })
    await context.route('**/*', async route => {
      if (route.request().resourceType() === 'document' || /\/(assets|favicon)\//.test(route.request().url())) {
        return route.fulfill({ response: await route.fetch() })
      }
      return route.fallback()
    })
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__pptTest?.squadManagement))
    await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
    const reopened = await openConnected(page)
    await expect(reopened.getByRole('button', { name: /A 小隊.*5 位成員/ })).toBeVisible()
    await expect(reopened.getByText('待送', { exact: true })).toBeVisible()
    expect((await inspect(page)).queue.map(({ op_id, payload }) => ({ op_id, payload })))
      .toEqual(before.map(({ op_id, payload }) => ({ op_id, payload })))
    server.setOffline(false)
    await context.setOffline(false)
    await expect.poll(() => server.requests.length, { timeout: 15_000 }).toBe(1)
    expect(server.requests[0]).toMatchObject({ op_id: before[0].op_id, payload: before[0].payload })
    await expect(reopened.getByText('待送', { exact: true })).toHaveCount(0)
  })

  test('未建班停用儲存，換班關閉確認及主視窗並清掉草稿', async ({ page, context }) => {
    const server = await controlledServer(context)
    await enterConnected(page)
    await page.evaluate(() => window.__pptTest.squadManagement.setNotCreated(true))
    const dialog = await openConnected(page)
    await expect(save(dialog)).toBeDisabled()
    await expect(dialog.getByRole('alert')).toHaveText('這個班沒有建成，不能再記')
    await page.evaluate(() => window.__pptTest.squadManagement.setNotCreated(false))
    await editA(dialog)
    await dialog.getByLabel('小隊名稱').fill('測試捨棄')
    await button(dialog, '清空成員').click()
    await page.evaluate(() => window.__pptTest.squadManagement.setNotCreated(true))
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await page.evaluate(scope => window.__pptTest.board.enterScope(scope), { ...DEMO_SCOPE, classId: '測試另一班' })
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(dialog).toHaveCount(0)
    await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
    const reopened = await openConnected(page)
    await expect(reopened.getByRole('button', { name: /A 小隊.*4 位成員/ })).toBeVisible()
    expect((await inspect(page)).queue).toHaveLength(0)
    expect(server.requests).toEqual([])
  })
})
