import { Buffer } from 'node:buffer'
import process from 'node:process'
import ExcelJS from 'exceljs'
import { expect, test } from '@playwright/test'
import { saveTestPin, pinPrompt, typeTestPin } from './pin-fixture.js'
import { button, clickCommentEntry, commentRow, dialogOf, enter, entryOf, expand, inspect, open, shot } from './comments-fixture.js'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

for (const width of [1180, 390, 1440]) {
  test(`${width} 正式入口為 M 視窗，學期、姓名、展開、草稿與還焦`, async ({ page }) => {
    await enter(page, { width, comments: [commentRow(1, { observation: '測試觀察', comment: '測試評語', motto: '測試箴言' }),
      commentRow(1, { observation: '測試舊學期' }, '114-1')] })
    const root = await open(page)
    await expect(root).toHaveClass(/ppt-dialog--m\b/)
    await expect(root.getByRole('heading', { name: '評語助手' })).toHaveCount(1)
    expect(await root.evaluate(node => node.getBoundingClientRect().height)).toBe(696)
    await expect(root.getByText('已完成 1/25')).toBeVisible()
    await expect(root.locator('[placeholder]')).toHaveCount(0)
    await shot(page, root, '平常')
    const close = button(root, '關閉')
    await expect(root).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(close).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button(root, /測試25/)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(close).toBeFocused()
    await expand(root)
    const observation = root.getByLabel('觀察紀錄', { exact: true })
    await expect(observation).toHaveValue('測試觀察')
    await shot(page, root, '展開')
    await root.getByLabel('科目').selectOption('數學')
    await button(root, '計算細心').click()
    await expect(observation).toHaveValue('測試觀察、計算細心')
    await observation.fill('測試編輯中')
    await expect(root.getByText('編輯中', { exact: true })).toBeVisible()
    await shot(page, root, '編輯中')
    await root.getByRole('combobox', { name: '學期', exact: true }).selectOption('114-1')
    await expect(observation).toHaveCount(0)
    const { queue } = await inspect(page)
    expect(queue).toHaveLength(1)
    expect(queue[0]).toMatchObject({ type: 'comment.save', expect: { rev: 1 },
      payload: { ...commentRow(1, {}).key, observation: '測試編輯中' } })
    await expand(root)
    await expect(observation).toHaveValue('測試舊學期')
    await page.keyboard.press('Escape')
    await expect(root).toHaveCount(0)
    await expect(width === 390 ? button(page, '功能選單') : entryOf(page)).toBeFocused()
  })
}

for (const width of [1180, 390]) {
  test(`${width} PIN 錯誤與解鎖，鎖上後關閉且未離焦草稿不入列`, async ({ page }) => {
    await enter(page, { width, demo: true })
    await saveTestPin(page)
    await button(page.locator('.ppt-work-topbar'), '已解鎖').click()
    await clickCommentEntry(page)
    await expect(pinPrompt(page)).toBeVisible()
    await expect(dialogOf(page)).toHaveCount(0)
    await shot(page, pinPrompt(page), '開窗 PIN')
    await typeTestPin(page, '1357')
    await expect(pinPrompt(page).getByText('PIN 不正確，請重輸')).toBeVisible()
    await shot(page, pinPrompt(page), 'PIN 錯誤')
    await typeTestPin(page)
    const root = dialogOf(page)
    await expand(root)
    await root.getByLabel('觀察紀錄', { exact: true }).fill('測試不應送出')
    const other = await page.context().newPage()
    await other.goto(page.url())
    await expect(pinPrompt(other)).toHaveCount(0)
    await expect(other.locator('[data-page="map"]')).toBeVisible()
    await other.evaluate(() => window.__pptTest.shell.navigate('work'))
    await button(other.locator('.ppt-work-topbar'), '已解鎖').click()
    await expect(root).toHaveCount(0)
    expect((await inspect(page)).queue).toHaveLength(0)
    await other.close()
  })

  test(`${width} 同列鎖定與清空只送差異，匯出確認版與公式形狀文字`, async ({ page }) => {
    await enter(page, { width, comments: [commentRow(1, { observation: '=1+1', motto: '測試箴言', comment: '測試評語' })] })
    const root = await open(page)
    await expand(root)
    await button(root, '鎖定評語').click()
    await expect(root.getByLabel('評語', { exact: true })).toBeDisabled()
    const motto = root.getByLabel('八字箴言', { exact: true })
    await motto.fill('')
    await motto.press('Tab')
    await expect.poll(async () => (await inspect(page)).queue.length).toBe(2)
    const { queue: [lock, save] } = await inspect(page)
    const key = commentRow(1, {}).key
    expect(lock).toMatchObject({ type: 'comment.set_lock', expect: { rev: 1 },
      payload: { ...key, comment_locked: true, motto_locked: false } })
    expect(save).toMatchObject({ type: 'comment.save', expect: { after_op: lock.op_id }, payload: { ...key, motto: '' } })
    const downloaded = page.waitForEvent('download')
    await button(root, '更多匯出選項').click()
    const confirmation = page.getByRole('alertdialog', {
      name: '還有 1 筆評語修改還沒送到伺服器，現在匯出的檔不會包含這些修改', exact: true,
    })
    await expect(confirmation).toBeVisible()
    await button(confirmation, '照現在的內容匯出').click()
    await button(root, '匯出五欄評語').click()
    const file = await downloaded
    expect(file.suggestedFilename()).toBe('測試班_114-2_評語.xlsx')
    const workbook = new ExcelJS.Workbook()
    const failure = await file.failure()
    if (failure === 'canceled' && process.env.PPT_WEALTH_BLOB_PROOF === '1') {
      test.info().annotations.push({ type: 'T112-SKIP', description: 'Chromium 寫檔取消，從同一下載事件的 Blob 驗證。' })
      const bytes = await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], file.url())
      await workbook.xlsx.load(Buffer.from(bytes))
    } else {
      expect(failure).toBeNull()
      await workbook.xlsx.readFile(await file.path())
    }
    const sheet = workbook.getWorksheet('學期評語')
    expect(sheet.getRow(3).values.slice(1)).toEqual(['座號', '姓名', '觀察紀錄', '評語', '八字箴言'])
    expect(sheet.getRow(4).values.slice(1)).toEqual([1, '測試01', '=1+1', '測試評語', '測試箴言'])
    expect(typeof sheet.getCell('C4').value).toBe('string')
  })

  test(`${width} 版本拒收回退一欄，在評語助手比較兩版後重送`, async ({ page }) => {
    const api = await enter(page, { width, connected: true, comments: [commentRow(1, { observation: '測試原稿' })] })
    const root = await open(page)
    await expand(root)
    api.reject('STALE_STATE')
    const observation = root.getByLabel('觀察紀錄', { exact: true })
    await observation.fill('測試草稿')
    await observation.press('Tab')
    await expect.poll(async () => (await inspect(page)).attention.length).toBe(1)
    await expect(observation).toHaveValue('測試原稿')
    const name = button(root, /測試01/).locator('.ppt-comments__name')
    expect(await name.evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return new Set([...range.getClientRects()].map(rect => rect.top)).size
    })).toBe(1)
    await shot(page, root, '存檔被改過')
    await button(root, '要處理 1').click()
    const issue = page.getByRole('alertdialog', { name: '需要處理' })
    await expect(issue).toContainText('測試原稿')
    await expect(issue).toContainText('測試草稿')
    await shot(page, issue, '需要處理')
    await button(issue, '仍要改').click()
    await expect.poll(() => api.requests.length).toBe(2)
    expect(api.requests[1].op_id).not.toBe(api.requests[0].op_id)
    expect(api.requests[1].expect).toEqual({ rev: 1 })
    await expect(observation).toHaveValue('測試草稿')
  })

  test(`${width} 未建班停用編輯，空名冊保留空狀態`, async ({ page }) => {
    await enter(page, { width, comments: [commentRow(1, {})] })
    const root = await open(page)
    await expand(root)
    await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
    await expect(root.getByText('這個班沒有建成，不能再記')).toBeVisible()
    await expect(root.getByLabel('觀察紀錄', { exact: true })).toBeDisabled()
    await shot(page, root, '未建班')
    const { rows } = await inspect(page)
    await page.evaluate(rows => window.__pptTest.board.loadConfirmed({ class_seq: 3, rows }), rows.filter(row => row.entity === 'student')
      .map(row => ({ ...row, rev: row.rev + 1, value: { ...row.value, enrollment_status: 'transferred' } })))
    await expect(root.getByText('尚無學生資料')).toBeVisible()
    await shot(page, root, '空狀態')
    await page.evaluate(scope => window.__pptTest.studentMode.selectClass({ ...scope, classId: '另一測試班' }), DEMO_SCOPE)
    await expect(root).toHaveCount(0)
  })
}

for (const width of [1180, 390]) {
  test(`${width} 本機失敗守住草稿和視窗，重試後才離開`, async ({ page }) => {
    await enter(page, { width, comments: [commentRow(1, {})] })
    const root = await open(page)
    await expand(root)
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add = function (value, key) {
        if (this.name === 'queuedOps' && window.__commentStorageBlocked) {
          throw new DOMException('測試失敗', 'QuotaExceededError')
        }
        return add.call(this, value, key)
      }
      window.__commentStorageBlocked = true
    })
    const observation = root.getByLabel('觀察紀錄', { exact: true })
    await observation.fill('測試要保留的草稿')
    await page.keyboard.press('Escape')
    await expect(root.getByText('沒有存進這台裝置')).toBeVisible()
    await expect(observation).toHaveValue('測試要保留的草稿')
    expect((await inspect(page)).queue).toHaveLength(0)
    await shot(page, root, '本機未存')
    await page.evaluate(() => { window.__commentStorageBlocked = false })
    await page.keyboard.press('Escape')
    await expect(root).toHaveCount(0)
    expect((await inspect(page)).queue).toHaveLength(1)
  })

  test(`${width} 評語初次讀取失敗可重試，有離線觀察時生成停用`, async ({ page }) => {
    await enter(page, { width, comments: [commentRow(1, { observation: '測試觀察' })] })
    await page.evaluate(() => {
      const getAll = IDBObjectStore.prototype.getAll
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === 'confirmedRows' && window.__commentReadBlocked) {
          throw new DOMException('測試失敗', 'InvalidStateError')
        }
        return getAll.apply(this, args)
      }
      window.__commentReadBlocked = true
    })
    await clickCommentEntry(page)
    const root = dialogOf(page)
    await expect(root.getByText('讀取評語失敗')).toBeVisible()
    await shot(page, root, '進窗讀取錯誤')
    await page.evaluate(() => { window.__commentReadBlocked = false })
    await button(root, '再試一次').click()
    await expand(root)
    await expect(button(root, '幫我寫')).toBeDisabled()
    await expect(root.getByText('連線後才能產生評語')).toBeVisible()
    await shot(page, root, '離線')
  })
}
