import { expect, test } from '@playwright/test'
import process from 'node:process'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const settings = page => page.getByRole('dialog', { name: '村莊設定', exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const tabs = (root, name) => root.getByRole('tab', { name, exact: true })
const inspect = page => page.evaluate(() => window.__pptTest.studentMode.inspect())
const save = dialog => button(dialog, '儲存設定')
const first = studentIdOf(1)
const second = studentIdOf(2)
const former = studentIdOf(3)
const jobId = '測試職務'
const job = (id, title, assignee_ids, fields = {}) => ({
  entity: 'job', key: { job_id: id }, rev: 1,
  value: { title, cycle: 'monthly', salary: 10, category: '幹部', icon: '📚', assignee_ids, disabled: false, ...fields },
})
const setting = (key, value) => ({ entity: 'setting', key: { key }, rev: 1, value: { value } })
const classRows = [
  ...DEMO_ROWS.map(row => row.key.student_id === former
    ? { ...row, rev: 2, value: { ...row.value, enrollment_status: 'transferred' } } : row),
  job(jobId, '圖書股長', [first, second, former]),
  job('值日職務', '值日生', [first], { cycle: 'daily' }),
  job('舊職務', '班長', [first]),
  job('停用職務', '整潔股長', [second], { disabled: true }),
  setting('dutyJobId', '值日職務'),
  setting('taskTypes', ['作業', '回條']),
  setting('semesterPeriods', { midterm: { start: '2026-09-01', end: '2026-11-14' } }),
]

async function controlled(page, { rejects = [], paid = true, legacy = false } = {}) {
  const origin = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(origin.hostname).toBe('127.0.0.1')
  let seq = 2
  const requests = []
  let offline = false
  const rows = new Map(classRows.map(row => [JSON.stringify([row.entity, row.key]), row]))
  await page.context().route(`${origin.origin}/api/v2/**`, async route => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const now = '2026-11-15T08:00:00Z'
    const send = json => route.fulfill({ json: { server_time: now, ...json } })
    if (path.endsWith('/read/classes')) return send({ classes: [] })
    if (path.endsWith('/read/state') || path.endsWith('/read/changes')) {
      const full = path.endsWith('/state')
      const payroll = [...rows.values()].filter(row => row.entity === 'job').map(({ key, value }) => ({
        ...key, pay_date: '2026-11-15', period: value.cycle === 'daily' ? '2026-11-15' : '2026-11',
        first_day: value.cycle === 'daily' ? '2026-11-15' : '2026-11-01',
        needs_legacy_confirmation: legacy && key.job_id === '舊職務',
        paid_students: key.job_id === jobId ? [{ student_id: first, paid_on: '2026-11-13' }] : [],
      }))
      return send({ class_id: body.class_id, class_seq: seq, rows: [...rows.values()], legacy_effects: [], payroll, agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, since_seq: body.since_seq, transactions: [], operations: [] }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    requests.push(...body.ops)
    if (offline) return route.abort()
    const receipts = body.ops.map(op => {
      const rejected = rejects.includes(op.type)
      const { job_id, key, value, ...fields } = op.payload
      const receipt = {
        op_id: op.op_id, replayed: false, status: rejected ? 'rejected' : 'committed',
        code: rejected ? 'STALE_STATE' : 'OK', warning: null, warnings: [], changes: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        class_seq: rejected ? null : ++seq, committed_at: rejected ? null : now,
      }
      if (rejected) return receipt
      if (op.type === 'payroll.run') {
        receipt.result.paid = paid ? [{ job_id: jobId, student_id: second, period: '2026-11', amount: 10 }] : []
        receipt.result.skipped = paid ? [] : [{ job_id: jobId, student_id: second, reason: 'already_paid', period: '2026-11' }]
        receipt.result.noop = !paid
        return receipt
      }
      const update = (entity, key, values) => {
        const address = JSON.stringify([entity, key])
        const previous = rows.get(address)
        const row = { entity, key, rev: (previous?.rev ?? 0) + 1, value: { ...previous?.value, ...values } }
        rows.set(address, row)
        receipt.changes.push({ ...row, prev_rev: previous?.rev ?? 0, prev_value: previous?.value ?? null, last_op_id: op.op_id })
      }
      if (op.type === 'setting.set') update('setting', { key }, { value })
      else if (op.type === 'class.update_info') {
        update('class', { class_id: DEMO_SCOPE.classId }, fields)
      } else if (op.type === 'job.save') update('job', { job_id }, { ...fields, disabled: false })
      else if (op.type === 'job.retire') update('job', { job_id }, { disabled: true })
      else if (op.type === 'job.set_assignees') update('job', { job_id }, { assignee_ids: fields.student_ids })
      return receipt
    })
    return send({ receipts, class_seq: seq })
  })
  await page.clock.setFixedTime(new Date('2026-11-15T08:00:00Z'))
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(async rows => {
    await window.__pptTest.demoClass.enter()
    await window.__pptTest.board.loadConfirmed({ rows, class_seq: 2, token: 'a'.repeat(64) })
    window.__pptTest.shell.navigate('work')
  }, classRows)
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  return { requests, setOffline: value => { offline = value } }
}

async function open(page) {
  await revealWorkFunctions(page)
  const entry = button(page, '村莊設定').first()
  await entry.focus()
  await page.keyboard.press('Enter')
  const dialog = settings(page)
  await expect(tabs(dialog, '一般設定')).toBeVisible({ timeout: 3000 })
  return { dialog }
}

test.use({ viewport: { width: 1180, height: 820 }, reducedMotion: 'reduce' })

for (const width of [1180, 390]) {
  test(`${width} 分頁鍵盤、刪除小框、取消草稿與還焦`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 820 })
    await controlled(page)
    const { dialog } = await open(page)
    await expect(dialog.getByRole('tab')).toHaveText([
      '一般設定', '職務設定', '行為規範', '商店設定', '貨幣設定', '自動化設定', '雲端同步', '評語設定',
    ])
    await expect(dialog.getByRole('heading', { name: '村莊基本資訊', exact: true })).toBeVisible()
    const general = dialog.getByRole('tabpanel', { name: '一般設定' })
    await expect(general.getByRole('heading', { name: '備份', exact: true })).toHaveCount(1)
    await expect(button(general, '匯出備份檔')).toBeVisible()
    await expect(dialog.getByText(/管理村莊的各項設定|雲端備份|匯入備份/)).toHaveCount(0)
    const clear = button(dialog.getByRole('tabpanel', { name: '一般設定' }), '清除此班級本地資料')
    await expect(clear).toHaveCount(1)
    await expect(clear).toBeVisible()
    await expect(dialog.getByLabel('新任務類型')).not.toHaveAttribute('placeholder')
    await tabs(dialog, '一般設定').focus()
    await page.keyboard.press('End')
    await expect(tabs(dialog, '評語設定')).toBeFocused()
    await expect(tabs(dialog, '評語設定')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Home')
    await expect(tabs(dialog, '一般設定')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(tabs(dialog, '職務設定')).toBeFocused()
    await expect(tabs(dialog, '職務設定')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Home')
    const remove = button(dialog, '刪除任務類型：回條')
    await remove.click()
    await expect(page.getByRole('alertdialog', { name: '刪除任務類型「回條」？' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(remove).toBeFocused()
    await dialog.getByLabel('村莊名稱').fill('尚未儲存')
    await button(dialog, '取消').click()
    await expect(button(page, '更多功能')).toBeFocused()
    expect((await inspect(page)).queue).toHaveLength(0)
    const { dialog: reopened } = await open(page)
    await expect(reopened.getByLabel('村莊名稱')).toHaveValue('測試班')
    expect(await reopened.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
}

test('一般差異儲存送三個版本，部分拒絕只回退該鍵', async ({ page }) => {
  const { requests } = await controlled(page, { rejects: ['setting.set'] })
  const { dialog } = await open(page)
  await dialog.getByLabel('村莊名稱').fill('測試新村莊')
  await dialog.getByLabel('新任務類型').fill('通知單')
  await dialog.getByLabel('新任務類型').press('Enter')
  await dialog.getByLabel('期中 迄').fill('')
  await save(dialog).click()
  await expect.poll(() => requests.length).toBe(3)
  expect(requests).toMatchObject([
    { type: 'class.update_info', payload: { name: '測試新村莊', alias: '', teacher_name: '測試老師', school_year: '115' }, expect: { rev: 1 } },
    { type: 'setting.set', payload: { key: 'taskTypes', value: ['作業', '回條', '通知單'] }, expect: { rev: 1 } },
    { type: 'setting.set', payload: { key: 'semesterPeriods', value: { midterm: { start: '2026-09-01', end: null } } }, expect: { rev: 1 } },
  ])
  await expect(dialog.getByText('有設定變更沒送成')).toBeVisible()
  await expect(dialog.getByLabel('村莊名稱')).toHaveValue('測試新村莊')
  await expect(dialog.getByText('通知單', { exact: true })).toHaveCount(0)
  await expect(dialog.getByLabel('期中 迄')).toHaveValue('2026/11/14')
})

test('同列過期保留其他鍵的草稿，第一次不入列', async ({ page }) => {
  const { requests } = await controlled(page)
  const { dialog } = await open(page)
  await dialog.getByLabel('村莊名稱').fill('測試舊草稿')
  await dialog.getByLabel('新任務類型').fill('通知單')
  await dialog.getByLabel('新任務類型').press('Enter')
  await page.evaluate(row => window.__pptTest.studentMode.writeRows([row]),
    { ...classRows.find(row => row.entity === 'class'), rev: 2, value: { ...classRows.find(row => row.entity === 'class').value, name: '測試他機名稱' } })
  await save(dialog).click()
  await expect(dialog.getByText('這項設定剛被另一台裝置修改，請確認後再儲存')).toBeVisible()
  await expect(dialog.getByLabel('村莊名稱')).toHaveValue('測試他機名稱')
  await expect(dialog.getByText('通知單', { exact: true })).toBeVisible()
  expect(requests).toHaveLength(0)
  await save(dialog).click()
  await expect.poll(() => requests.map(op => op.type)).toEqual(['setting.set'])
})

test('快速分配保留原轉出指派，可移除且與改職稱共用版本鏈', async ({ page }) => {
  const { requests } = await controlled(page)
  const { dialog } = await open(page)
  await tabs(dialog, '職務設定').click()
  const title = dialog.getByLabel('職稱', { exact: true }).and(dialog.locator('input[value="圖書股長"]'))
  await title.fill('測試新職稱')
  await button(dialog, '快速分配').click()
  const quick = page.getByRole('dialog', { name: '快速分配' })
  await quick.getByLabel('職稱').selectOption(jobId)
  await expect(quick.getByText('已指派', { exact: true })).toBeVisible()
  await expect(quick.getByText('未指派', { exact: true })).toBeVisible()
  await button(quick, '移除指派：測試03').click()
  await expect(quick.getByText('3號 測試03', { exact: true })).toHaveCount(0)
  await button(quick, '確定').click()
  await save(dialog).click()
  await expect.poll(() => requests.length).toBe(2)
  expect(requests[0]).toMatchObject({ type: 'job.save', payload: { job_id: jobId, title: '測試新職稱' }, expect: { rev: 1 } })
  expect(requests[1]).toMatchObject({
    type: 'job.set_assignees', payload: { job_id: jobId, student_ids: [first, second] }, expect: { after_op: requests[0].op_id },
  })
})

for (const paid of [true, false]) {
  test(`部分已發分組、跨期選擇與${paid ? '實發' : '零實發'}收據`, async ({ page }) => {
    const { requests } = await controlled(page, { paid, legacy: true })
    const { dialog } = await open(page)
    await tabs(dialog, '職務設定').click()
    await button(dialog, '發放薪資').click()
    const pay = page.getByRole('dialog', { name: '發放薪資', exact: true })
    await expect(pay.getByText('這次發', { exact: true })).toBeVisible()
    await expect(pay.getByText('2026/11/13 發過', { exact: false })).toBeVisible()
    await expect(pay.getByText('跨切換日：班長', { exact: true })).toBeVisible()
    await expect(pay.getByText('值日職務：值日生', { exact: true })).toBeVisible()
    await expect(pay.getByText('總計 1 人', { exact: true })).toBeVisible()
    await expect(pay.getByText(/只發.+這一期/)).toHaveCount(0)
    expect(requests).toHaveLength(0)
    await button(pay, '確認發放').click()
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0]).toMatchObject({
      type: 'payroll.run', payload: { job_ids: [jobId], pay_date: '2026-11-15', include_legacy_periods: false },
    })
    expect(requests[0]).not.toHaveProperty('expect')
    await expect(pay.getByText(`已發放 ${paid ? 1 : 0} 人`, { exact: true })).toBeVisible()
  })
}

test('未建班停用儲存，換班關閉小框和設定', async ({ page }) => {
  await controlled(page)
  const { dialog } = await open(page)
  await button(dialog, '刪除任務類型：回條').click()
  await page.evaluate(() => window.__pptTest.studentMode.selectClass(null))
  await expect(settings(page)).toHaveCount(0)
  await expect(page.getByRole('alertdialog', { name: '刪除任務類型「回條」？' })).toHaveCount(0)
  await page.evaluate(async scope => {
    window.__pptTest.board.enterScope(scope)
    await window.__pptTest.studentMode.setClassState({ notCreated: true })
  }, DEMO_SCOPE)
  const { dialog: returned } = await open(page)
  await expect(returned.getByText('這個班沒有建成，不能再記', { exact: true })).toBeVisible()
  await expect(save(returned)).toBeDisabled()
})
import { revealWorkFunctions } from './work-menu-fixture.js'

test.describe('發薪日期文字', () => {
  test.use({ timezoneId: 'America/Los_Angeles' })

  test('發薪預覽與收據顯示同一天，送出資料日期與日月期別', async ({ page }) => {
    const { requests } = await controlled(page, { legacy: true })
    const { dialog } = await open(page)
    await tabs(dialog, '職務設定').click()
    await button(dialog, '發放薪資').click()
    const pay = page.getByRole('dialog', { name: '發放薪資', exact: true })
    const value = pay.locator('.ppt-settings__pair', { has: page.getByText('發薪日', { exact: true }) })
      .locator('strong').nth(1)
    await expect.soft(value).toHaveText('2026/11/15（今天）')
    await expect.soft(pay.getByText('1號 測試01 · 2026/11/13 發過', { exact: true })).toBeVisible()
    for (const [title, period] of [
      ['值日職務：值日生', '期別：2026/11/15'],
      ['跨切換日：班長', '期別：2026 年 11 月'],
    ]) {
      const row = pay.locator('.ppt-settings__pay-row', { has: page.getByText(title, { exact: true }) })
      await expect.soft(row.getByText(period, { exact: true })).toBeVisible()
    }
    await button(pay, '確認發放').click()
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0]).toMatchObject({ type: 'payroll.run', payload: { pay_date: '2026-11-15' } })
    await expect(pay.getByText('已發放 1 人', { exact: true })).toBeVisible()
    await expect.soft(value).toHaveText('2026/11/15（今天）')
  })
})
