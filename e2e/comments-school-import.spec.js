import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { button, commentRow, dialogOf, enter, entryOf, expand, inspect, open } from './comments-fixture.js'
import { originalExport, originalWorkbook, readHeaders, schoolRows, schoolSetting } from './comment-school-fixture.js'
import { artifact, choose, importDialog, importName, sampleRow, schoolWorkbook, sheetName, upload } from './comment-import-fixture.js'
import { pinPrompt, saveTestPin, typeTestPin } from './pin-fixture.js'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { expectedKeys } from '../src/revamp/comments/comment-assessment.test-helper.js'

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })
const noChanges = '沒有要更新的內容'
const write = root => button(root, /^寫入 \d+ 人$/)
const changeFile = root => button(root, '重新選檔')
const termSetting = value => ({ entity: 'setting', key: { key: 'currentSemester' }, rev: 1, value: { value } })
const shot = (page, filename) => artifact('PPT_COMMENT_IMPORT_SHOTS', filename + '.png', page)
const compare = (name, data) => artifact('PPT_COMMENT_IMPORT_COMPARE', name, data)
const workbook = async (rows, name) => upload(await schoolWorkbook(rows), name)
async function persisted(page) {
  const { rows, queue, operations, attention } = await inspect(page)
  return { rows, queue, operations, attention }
}

async function start(page, parent, payload) {
  expect(await choose(page, button(parent, importName), payload)).toBe('.xlsx')
  const root = importDialog(page)
  await expect(root).toBeVisible()
  return root
}

async function download(page, control) {
  const pending = page.waitForEvent('download')
  await control.click()
  const file = await pending
  const failure = await file.failure()
  if (failure === 'canceled' && process.env.PPT_WEALTH_BLOB_PROOF === '1') {
    return Buffer.from(await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], file.url()))
  }
  expect(failure).toBeNull()
  return readFile(await file.path())
}

test('正本檔從正式入口逐欄入列；歷史畫面仍寫當前班級學期，空白與觀察不改寫', async ({ page }) => {
  const original = await originalExport(process.env.PPT_COMMENT_IMPORT_REFERENCE)
  const header = await readHeaders()
  expect(original.name).toBe(sheetName)
  expect({ row0: original.rows[0], row1: original.rows[1], merges: original.merges }).toEqual(header)
  const bytes = await originalWorkbook(original)
  const rows = schoolRows().filter(({ entity }) => entity === 'student')
  const comments = [
    ...rows, termSetting('114-1'), schoolSetting({ grade: 5, classNum: 12 }),
    commentRow(1, { observation: '測試觀察' }, '114-1', 7), commentRow(1, { comment: '測試歷史' }, '114-2'),
    { entity: 'comment_assessment', key: { student_id: studentIdOf(1), semester: '114-1' },
      value: { group_activity: '測試原值' }, rev: 4 },
  ]
  await enter(page, { comments })
  const parent = await open(page)
  await parent.getByRole('combobox', { name: '學期', exact: true }).selectOption('114-2')
  const toolbar = parent.locator('.ppt-comments__exports')
  const tops = await toolbar.getByRole('button').evaluateAll(controls => controls.map(control => control.getBoundingClientRect().top))
  expect(new Set(tops).size).toBe(1)
  const before = await persisted(page)
  const root = await start(page, parent, upload(bytes, original.filename))
  await expect(root.getByRole('columnheader')).toHaveText(['座號', '檔案裡的姓名', '班上的姓名', '會更新的內容', '狀態'])
  await expect(root.getByText('寫進：測試班　114學年 第1學期')).toBeVisible()
  await expect(root.getByText('檔案的年級或班序與這個班不同')).toBeVisible()
  await expect(root.getByText('有問題 1 列')).toBeVisible()
  await expect(root.getByText('座號格式不正確')).toBeVisible()
  await expect(root.getByText('行為 25 項、具體建議 5 格、多元表現 5 格、評語、八字箴言')).toHaveCount(3)
  await expect(write(root)).toHaveText('寫入 3 人')
  await shot(page, '1180-核對')
  await write(root).dblclick()
  await expect(root.getByText('待送', { exact: true })).toHaveCount(6)
  const after = await inspect(page)
  const expected = original.rows.slice(2, 5).flatMap((row, i) => {
    const key = { student_id: studentIdOf(i + 1), semester: '114-1' }
    return [
      { type: 'comment_assessment.save', expect: { rev: i === 0 ? 4 : 0 },
        payload: { ...key, ...Object.fromEntries(expectedKeys.map((field, c) => [field, row[c + 4]])) } },
      { type: 'comment.save', expect: { rev: i === 0 ? 7 : 0 }, payload: { ...key, comment: row[39], motto: row[40] } },
    ]
  })
  const actual = after.queue.map(({ type, expect, payload }) => ({ type, expect, payload }))
  expect(actual).toEqual(expected)
  expect(after.queue.every(op => op.accountId === DEMO_SCOPE.accountId && op.classId === DEMO_SCOPE.classId)).toBeTruthy()
  expect(after.rows).toEqual(before.rows)
  expect(new Set(after.queue.map(op => op.batch_id)).size).toBe(1)
  await compare('正本產檔.xlsx', bytes)
  await compare('正本匯入核對.json', JSON.stringify({
    sheetName, header, expected, actual, differences: 0, operationCount: actual.length,
  }, null, 2))
})

test('新版下載原檔往返沒有新增操作；五欄檔選回時清空可寫預覽', async ({ page }) => {
  const rows = schoolRows().map(row => row.entity === 'comment' && row.key.student_id === studentIdOf(2) &&
    row.key.semester === '114-1' ? { ...row, value: { ...row.value, motto: "'=測試箴言" } } : row)
  await enter(page, { comments: [...rows, termSetting('114-1')] })
  const parent = await open(page)
  const before = await persisted(page)
  const bytes = await download(page, button(parent, '匯出'))
  const root = await start(page, parent, upload(bytes))
  await expect(root.getByText(noChanges)).toHaveCount(3)
  await expect(write(root)).toBeDisabled()
  expect(await persisted(page)).toEqual(before)
  await compare('新版往返檔.xlsx', bytes)
  await compare('新版往返核對.json', JSON.stringify({ unchanged: 3, invalidSeat: 1, newOperations: 0 }))
  await button(root, '取消').press('Enter')
  await expect(button(parent, importName)).toBeFocused()
  await button(parent, '更多匯出選項').click()
  const five = await download(page, button(parent, '匯出五欄評語'))
  const preview = await start(page, parent, await workbook([sampleRow(1, { AN: '測試新值' })]))
  await expect(write(preview)).toBeEnabled()
  await choose(page, changeFile(preview), upload(five, '測試五欄.xlsx'))
  await expect(preview.getByText('學校檔表頭不符，請重新選檔')).toBeVisible()
  await expect(write(preview)).toBeDisabled()
  await expect(preview.getByText('可寫入 1 人')).toHaveCount(0)
  await shot(page, '1180-表頭錯誤')
  expect(await persisted(page)).toEqual(before)
})

for (const checked of [false, true]) {
  test('姓名差異' + (checked ? '勾選才入列' : '未勾不寫，其他有效列照寫'), async ({ page }) => {
    await enter(page)
    const parent = await open(page)
    const source = await workbook([sampleRow('01', { AN: '測試甲' }), sampleRow(2, { D: '測試09', AO: '測試乙' }),
      sampleRow(99, { AN: '測試丙' })])
    const root = await start(page, parent, source)
    await expect(root.getByText('姓名不同 1 人')).toBeVisible()
    await expect(root.getByText('有問題 1 列')).toBeVisible()
    const check = root.getByRole('checkbox', { name: '確認是同一人' })
    await expect(check).not.toBeChecked()
    await check.press('Space')
    await expect(write(root)).toHaveText('寫入 2 人')
    await choose(page, changeFile(root))
    await expect(check).toBeChecked()
    await choose(page, changeFile(root), source)
    await expect(check).not.toBeChecked()
    await expect(write(root)).toHaveText('寫入 1 人')
    if (checked) {
      await check.press('Space')
      await shot(page, '1180-姓名確認')
    }
    await write(root).press('Enter')
    await expect(root.getByText('待送', { exact: true })).toHaveCount(checked ? 2 : 1)
    expect((await inspect(page)).queue.map(op => op.payload.student_id)).toEqual(
      checked ? [studentIdOf(1), studentIdOf(2)] : [studentIdOf(1)])
  })
}

test('390 手機卡片、長檔名與姓名、觸控尺寸、鍵盤循環及焦點歸還', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  try {
    const page = await context.newPage()
    await enter(page, { width: 390 })
    const parent = await open(page)
    const controls = await parent.locator('.ppt-comments__exports button').allTextContents()
    expect(controls).toEqual(['匯出', importName, '更多匯出選項'])
    const longName = '測試09'.repeat(24)
    const rows = Array.from({ length: 10 }, (_, index) => sampleRow(index + 1, {
      D: index === 0 ? longName : '測試' + String(index + 1).padStart(2, '0'), AI: '測試活動',
    }))
    const root = await start(page, parent, await workbook(rows, '測試'.repeat(40) + '.xlsx'))
    await expect(root.getByRole('columnheader')).toHaveCount(0)
    await expect(root.getByText('檔案：' + longName, { exact: true })).toBeVisible()
    await expect(root.getByText('班上：測試01')).toBeVisible()
    await expect(root.getByRole('cell', { name: '測試02', exact: true })).toHaveCount(1)
    const close = button(root, '關閉')
    const cancel = button(root, '取消')
    await expect(close).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(close).toBeFocused()
    const check = root.getByRole('checkbox', { name: '確認是同一人' })
    await check.tap()
    await expect(check).toBeChecked()
    const scroll = root.locator('[data-comment-import-scroll]')
    await expect.poll(() => scroll.evaluate(node => node.scrollHeight > node.clientHeight)).toBeTruthy()
    await scroll.evaluate(node => { node.scrollTop = node.scrollHeight })
    await expect(write(root)).toBeInViewport()
    await scroll.evaluate(node => { node.scrollTop = 0 })
    const sizes = await root.evaluate(node => ({
      overflows: [document.documentElement, node, ...node.querySelectorAll('[data-comment-import-scroll]')]
        .map(item => item.scrollWidth - item.clientWidth),
      controls: [...node.querySelectorAll('button:not(:disabled), input[type=checkbox]')].map(item => {
        const { height, width } = (item.closest('label') ?? item).getBoundingClientRect()
        return Math.min(height, width)
      }),
    }))
    expect(sizes.overflows).toEqual([0, 0, 0])
    expect(Math.min(...sizes.controls)).toBeGreaterThanOrEqual(44)
    expect((await write(root).boundingBox()).y).toBeLessThan((await cancel.boundingBox()).y)
    await shot(page, '390-核對')
    await page.keyboard.press('Escape')
    await expect(root).toHaveCount(0)
    await expect(button(parent, importName)).toBeFocused()
  } finally {
    await context.close()
  }
})

test('未完成同步或班級未建成時停用；確認有名冊才能選檔', async ({ page }) => {
  await enter(page)
  const parent = await open(page)
  await expand(parent)
  const observation = parent.getByLabel('觀察紀錄', { exact: true })
  await observation.fill('測試開窗前草稿')
  await expect(observation).toBeFocused()
  await parent.locator('input[type=file]').setInputFiles(await workbook([sampleRow(1, { AN: '測試匯入' })]))
  const root = importDialog(page)
  await expect(write(root)).toBeEnabled()
  expect((await inspect(page)).queue).toMatchObject([{ payload: { observation: '測試開窗前草稿' } }])
  await button(root, '取消').click()
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
  await expect(button(parent, importName)).toBeDisabled()
  await expect(parent.getByText('這個班沒有建成，不能再記')).toBeVisible()
  const moved = (await inspect(page)).rows.filter(row => row.entity === 'student')
    .map(row => ({ ...row, rev: row.rev + 1, value: { ...row.value, enrollment_status: 'transferred' } }))
  await page.evaluate(async rows => {
    await window.__pptTest.studentMode.setClassState({ notCreated: false })
    await window.__pptTest.board.loadConfirmed({ class_seq: 3, rows })
    await window.__pptTest.studentMode.setClassState({ seenSeq: 4 })
  }, moved)
  await expect(button(parent, importName)).toBeDisabled()
  await expect(parent.getByText('資料尚未同步，請連線後再試')).toBeVisible()
})

test('已開的評語匯入核對遇封存時保留預覽，停用寫入及選檔', async ({ page }) => {
  await enter(page)
  const parent = await open(page)
  const before = await persisted(page)
  const root = await start(page, parent, await workbook([sampleRow(1, { AN: '測試匯入' })]))
  await expect(write(root)).toBeEnabled()
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({
    classSummary: { status: 'archived' }, classSummaryRev: 8,
  }))
  await expect(write(root)).toBeDisabled()
  await expect(changeFile(root)).toBeDisabled()
  await expect(root.getByText('這個班已封存，不能再記', { exact: true })).toBeVisible()
  await expect(root.getByRole('cell', { name: '測試01', exact: true }).first()).toBeVisible()
  await write(root).evaluate(control => control.click())
  expect(await persisted(page)).toEqual(before)
  await button(root, '取消').click()
  await expect(button(parent, importName)).toBeDisabled()
  await expect(button(parent, '匯出')).toBeEnabled()
})

test('PIN 閘門與解析中離班、跨頁鎖定均關閉匯入且沒有入列', async ({ page }) => {
  await enter(page, { demo: true })
  await saveTestPin(page)
  await button(page.locator('.ppt-work-topbar'), '已解鎖').click()
  await entryOf(page).click()
  await expect(pinPrompt(page)).toBeVisible()
  await expect(dialogOf(page)).toHaveCount(0)
  await typeTestPin(page)
  const root = await start(page, dialogOf(page), await workbook([sampleRow(1, { AN: '測試評語' })]))
  const other = await page.context().newPage()
  await other.goto(page.url())
  await expect(pinPrompt(other)).toHaveCount(0)
  await expect(other.locator('[data-page="map"]')).toBeVisible()
  await other.evaluate(() => window.__pptTest.shell.navigate('work'))
  await button(other.locator('.ppt-work-topbar'), '已解鎖').click()
  await expect(root).toHaveCount(0)
  expect((await inspect(page)).queue).toHaveLength(0)
  await other.close()
  await entryOf(page).click()
  await typeTestPin(page)
  await page.evaluate(() => { File.prototype.arrayBuffer = () => new Promise(() => {}) })
  const reading = await start(page, dialogOf(page), await workbook([sampleRow(1, { AN: '測試評語' })]))
  await page.evaluate(scope => window.__pptTest.studentMode.selectClass({ ...scope, classId: '另一測試班' }), DEMO_SCOPE)
  await expect(reading).toHaveCount(0)
  expect((await inspect(page)).queue).toHaveLength(0)
})

test('另一裝置在核對後更新，重建核對並取消舊姓名勾選', async ({ page }) => {
  await enter(page)
  const root = await start(page, await open(page), await workbook([
    sampleRow(1, { D: '測試09', AN: '測試評語', AO: '測試箴言' }),
  ]))
  const check = root.getByRole('checkbox', { name: '確認是同一人' })
  await check.check()
  await page.evaluate(row => window.__pptTest.board.loadConfirmed({ class_seq: 3, rows: [row] }),
    commentRow(1, { comment_locked: true }))
  await write(root).click()
  await expect(root.getByText('核對資料已有更新，請重新確認')).toBeVisible()
  await expect(root.getByText('評語已鎖定，不動', { exact: false })).toBeVisible()
  await expect(check).not.toBeChecked()
  await expect(write(root)).toBeDisabled()
  expect((await inspect(page)).queue).toHaveLength(0)
})

test('受控後端逐實體結算，待送後同一人評量成立、評語拒收', async ({ page, context }) => {
  await enter(page, { connected: true })
  const api = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(api.hostname).toBe('127.0.0.1')
  let finish
  let request
  const received = new Promise(resolve => { request = resolve })
  const released = new Promise(resolve => { finish = resolve })
  await context.route(api.origin + '/api/v2/ops', async route => {
    const body = route.request().postDataJSON()
    request(body)
    await released
    const receipts = body.ops.map(op => {
      const { student_id, semester, ...value } = op.payload
      const committed = op.type === 'comment_assessment.save'
      return { op_id: op.op_id, status: committed ? 'committed' : 'rejected', code: committed ? 'OK' : 'STALE_STATE',
        replayed: false, class_seq: committed ? 3 : null, committed_at: committed ? '2026-12-01T00:00:00Z' : null,
        warnings: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
        changes: committed ? [{ entity: 'comment_assessment', key: { student_id, semester }, value,
          rev: 1, prev_rev: 0, prev_value: null, last_op_id: op.op_id }] : [],
        ...(!committed && { current: { rev: 0, value: null } }),
      }
    })
    await route.fulfill({ json: { server_time: '2026-12-01T00:00:00Z', class_seq: 3, receipts } })
  })
  try {
    const root = await start(page, await open(page), await workbook([sampleRow(1, { AI: '測試活動', AN: '測試評語' })]))
    await context.setOffline(true)
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add
      let count = 0
      IDBObjectStore.prototype.add = function (value, ...rest) {
        if (this.name === 'queuedOps' && ++count === 2) {
          IDBObjectStore.prototype.add = add
          throw new DOMException('測試寫入失敗', 'QuotaExceededError')
        }
        return add.call(this, value, ...rest)
      }
    })
    await write(root).click()
    await expect(root.getByText('沒有存進這台裝置')).toBeVisible()
    expect((await inspect(page)).queue).toHaveLength(0)
    await write(root).click()
    await expect(root.getByText('待送', { exact: true })).toHaveCount(2)
    expect((await inspect(page)).queue).toHaveLength(2)
    await context.setOffline(false)
    const body = await received
    expect(body.ops.map(op => op.type)).toEqual(['comment_assessment.save', 'comment.save'])
    finish()
    await expect(root.getByText('行為與多元表現：成立')).toBeVisible()
    await expect(root.getByText('評語／八字箴言：拒收')).toBeVisible()
    await shot(page, '1180-混合結算')
    await button(root, '取消').click()
    await expect(dialogOf(page).getByRole('button', { name: '要處理 1' })).toBeVisible()
  } finally {
    await context.setOffline(false)
    finish()
  }
})
