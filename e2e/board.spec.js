import process from 'node:process'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const date = '2026-11-15'
const when = new Date(date + 'T09:00:00+08:00')
const col = '[data-ppt-work-col="1"]'
const board = page => page.locator('.ppt-board')
const roster = [studentIdOf(3), studentIdOf(12)]
const notes = [
  { id: 'a', text: '明天帶彩色筆', color: 0, rotation: -1.5 },
  { id: 'b', text: '週五交回條', color: 2, rotation: 1.2 },
  { id: 'c', text: '下週一校外教學\n穿運動服、帶水壺', color: 1, rotation: -0.6 },
]
const assigned = { notes, roster, jobId: 'work' }
const samples = [
  ['01-第一次使用', { notes }],
  ['02-還沒指定', { notes, jobId: 'work' }],
  ['03-已指定', assigned],
  ['04-已發薪', { ...assigned, paid: Object.fromEntries(roster.map(id => [id, 100])) }],
  ['05-沒有公告', { ...assigned, notes: [] }],
]
const gear = page => page.getByRole('button', { name: '編輯村莊布告欄' })
const calendar = page => page.getByRole('dialog', { name: '月曆' })
const shots = process.env.PPT_BOARD_SCREENSHOTS

test.use({ timezoneId: 'Asia/Taipei' })

async function open(page, width = 1180, height = 820) {
  await page.setViewportSize({ width, height })
  await page.clock.setFixedTime(when)
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toBeVisible()
  await page.evaluate(async () => {
    await window.__pptTest.workPage.seedTodayTasks([{}, {}, {}])
    window.__pptTest.shell.navigate('work')
  })
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
}

async function seed(page, sample) {
  await page.evaluate(input => window.__pptTest.board.seed(input), sample)
}

async function shot(locator, name) {
  if (shots) await locator.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' })
}

async function queueSnapshot(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const opening = indexedDB.open('ppt-revamp')
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => {
      const db = opening.result
      const tx = db.transaction('queuedOps', 'readonly')
      const records = tx.objectStore('queuedOps').getAll()
      tx.oncomplete = () => {
        db.close()
        resolve({ records: records.result, summary: [...document.querySelectorAll('[data-sync-kind], [data-banner]')].map(item => item.outerHTML) })
      }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }))
}

for (const [width, height, columnWidth] of [[1180, 820, 250], [1163, 820, 250], [1440, 900, 290], [1423, 900, 290]]) {
  test(`${width} 首屏放得下標題、值日生與公告`, async ({ page }, info) => {
    const external = []
    page.on('request', request => {
      if (new URL(request.url()).origin !== new URL(info.project.use.baseURL).origin) external.push(request.url())
    })
    await open(page, width, height)
    await seed(page, assigned)
    const metrics = await board(page).evaluate(element => {
      const column = element.parentElement
      const rect = node => {
        const { x, y, width, height, bottom } = node.getBoundingClientRect()
        return { x, y, width, height, bottom }
      }
      return {
        column: rect(column), board: rect(element), journal: rect(element.previousElementSibling),
        title: rect(element.querySelector('h2')), duty: rect(element.querySelector('.ppt-board__duty')),
        notes: Array.from(element.querySelectorAll('.ppt-board__note'), rect),
        clipped: [...element.querySelectorAll('h2, li, button, .ppt-board__note')].filter(node => {
          if (!node.matches('.ppt-look-icon-btn')) return node.scrollWidth > node.clientWidth
          const buttonBox = node.getBoundingClientRect()
          return [...node.children].some(child => {
            const contentBox = child.getBoundingClientRect()
            return contentBox.left < buttonBox.left || contentBox.right > buttonBox.right
          })
        }).length,
        scrollY: window.scrollY,
        boardText: element.innerText,
      }
    })
    await info.attach('首屏量測', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' })
    expect(metrics.column.width).toBe(columnWidth)
    expect(metrics.board.width).toBe(columnWidth)
    expect(metrics.board.y - metrics.journal.bottom).toBe(16)
    expect(metrics.notes).toHaveLength(3)
    expect([metrics.title, metrics.duty, ...metrics.notes].every(rect => rect.bottom <= height)).toBe(true)
    expect(metrics.scrollY).toBe(0)
    expect(metrics.clipped).toBe(0)
    expect(external).toEqual([])
    if (width === 1440 || width === 1180) await shot(page, `首屏-${width}`)
  })
}

test('五格、兩條首次入口、座號驗證、重設及發薪演練，空佇列不變', async ({ page }) => {
  await open(page)
  for (const [name, sample] of samples) {
    await seed(page, sample)
    await shot(page.locator(col), name)
  }
  const before = await queueSnapshot(page)
  expect(before.records).toEqual([])
  await seed(page, { notes, jobs: [] })
  await board(page).getByRole('button', { name: '從現有選擇' }).click()
  await expect(board(page).getByText('尚無職務，請先到設定中新增')).toBeVisible()
  await board(page).getByRole('button', { name: '一鍵建立' }).click()
  const field = page.getByRole('textbox', { name: '值日生座號' })
  await expect(field).toBeVisible()
  await seed(page, { notes })
  await board(page).getByRole('button', { name: '從現有選擇' }).click()
  await board(page).getByRole('button', { name: '測試職務' }).click()
  await field.fill('3 99')
  await board(page).getByRole('button', { name: '確定', exact: true }).click()
  await expect(board(page).getByText('座號範圍 1~25，空格或逗號分隔')).toBeVisible()
  await shot(board(page), '座號不合')
  await expect(board(page).locator('li')).toHaveCount(0)
  await field.fill('3 12，3、12')
  await field.press('Enter')
  await expect(board(page).locator('li')).toHaveText(['3 號 測試03', '12 號 測試12'])
  await board(page).getByRole('button', { name: '發薪' }).click()
  await expect(board(page).getByRole('button', { name: '待送' })).toBeDisabled()
  await expect(board(page).getByText(/已發放/)).toHaveCount(0)
  await shot(board(page), '發薪待送')
  await page.evaluate(() => window.__pptTest.board.settlePay())
  await expect(board(page).getByRole('button', { name: '已發放' })).toBeDisabled()
  await expect(board(page).getByText('已發放 100 pt / 人')).toBeVisible()
  await board(page).getByRole('button', { name: '重新設定' }).click()
  await field.fill('3')
  await expect(board(page).locator('li')).toHaveCount(2)
  await field.press('Enter')
  await expect(board(page).locator('li')).toHaveCount(1)
  await expect(board(page).getByText('已發放 100 pt / 人')).toBeVisible()
  expect(await queueSnapshot(page)).toEqual(before)
})

for (const ratio of [1, 2]) {
  test.describe(`像素比 ${ratio}`, () => {
    test.use({ deviceScaleFactor: ratio })
    test('六色實際對比、旋轉、圖釘、素材尺寸與字級', async ({ page }, info) => {
      await open(page)
      const long = '測試公告'.repeat(52)
      const colors = Array.from({ length: 6 }, (_, color) => ({ id: String(color), color, rotation: color % 2 ? 2 : -2, text: color === 5 ? long : '第一行\n第二行' }))
      await seed(page, { ...assigned, notes: colors })
      const metrics = await board(page).evaluate(async element => {
        const channels = rgb => rgb.match(/\d+/g).slice(0, 3).map(value => {
          const channel = Number(value) / 255
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
        })
        const luminance = rgb => channels(rgb).reduce((value, channel, index) => value + channel * [0.2126, 0.7152, 0.0722][index], 0)
        const img = element.querySelector('img')
        await img.decode()
        const slot = img.getBoundingClientRect()
        const density = decodeURIComponent(new URL(img.currentSrc).pathname).match(/\/board(@2x)?-[^/]+\.png$/)
        if (!density) throw new Error('標題圖未使用獨立素材')
        const notes = Array.from(element.querySelectorAll('.ppt-board__note'), note => {
          const style = getComputedStyle(note)
          const pin = getComputedStyle(note, '::before')
          const transform = new DOMMatrix(style.transform)
          return {
            fg: style.color, bg: style.backgroundColor,
            contrast: (luminance(style.backgroundColor) + 0.05) / (luminance(style.color) + 0.05),
            angle: Math.atan2(transform.b, transform.a) * 180 / Math.PI,
            pin: [pin.width, pin.height], font: parseFloat(style.fontSize),
            whitespace: style.whiteSpace, align: style.textAlign, text: note.textContent,
          }
        })
        const targetFonts = Array.from(element.querySelectorAll('button, input'), node => parseFloat(getComputedStyle(node).fontSize))
        return { icon: [slot.width, slot.height, density[1] ? 2 : 1, img.alt], notes, targetFonts, animations: element.getAnimations({ subtree: true }).length }
      })
      expect(metrics.icon).toEqual([20, 20, ratio, ''])
      expect(new Set(metrics.notes.map(note => note.bg)).size).toBe(6)
      for (const [index, note] of metrics.notes.entries()) {
        expect(note.contrast).toBeGreaterThanOrEqual(4.5)
        expect(Math.abs(note.angle)).toBeLessThanOrEqual(2.001)
        expect(note.pin[0]).toBe('3px')
        expect(parseFloat(note.pin[1])).toBeGreaterThan(0)
        expect(note.font).toBeGreaterThanOrEqual(14)
        expect(note.whitespace).toBe('pre-wrap')
        expect(note.align).toBe('left')
        expect(note.text).toBe(colors[index].text)
      }
      expect(await board(page).locator('button, input').evaluateAll(undersizedControls)).toEqual([])
      expect(metrics.targetFonts.every(font => font >= 12)).toBe(true)
      expect(metrics.animations).toBe(0)
      await info.attach('素材量測', { body: JSON.stringify(metrics), contentType: 'application/json' })
      if (ratio === 1) {
        await shot(board(page), '六色')
        await board(page).evaluate(element => { element.style.filter = 'grayscale(1)' })
        await shot(board(page), '六色-灰階')
      }
    })
  })
}

test('月曆覆蓋三點零位移，切換日期不換值日，長名單與公告仍可內捲', async ({ page }, info) => {
  await open(page)
  await seed(page, { ...samples[3][1] })
  const anchors = () => page.evaluate(() => ['.ppt-board__head', '.ppt-today__title', '.ppt-plaza-card'].map(selector => {
    const { x, y } = document.querySelector(selector).getBoundingClientRect()
    return [x, y]
  }))
  const closed = await anchors()
  const [x, y] = closed[0]
  const hit = () => page.evaluate(([left, top]) => {
    const node = document.elementFromPoint(left + 10, top + 15)
    return [Boolean(node?.closest('.ppt-board')), node?.closest('[role="dialog"]')?.getAttribute('aria-label') ?? null]
  }, [x, y])
  expect(await hit()).toEqual([true, null])
  await page.getByRole('button', { name: '展開月曆' }).click()
  await expect(calendar(page)).toBeVisible()
  expect(await hit()).toEqual([false, '月曆'])
  expect(await anchors()).toEqual(closed)
  await shot(page, '月曆覆蓋')
  await calendar(page).locator('button[data-date="2026-11-18"]').click()
  await expect(page.locator('.ppt-journal time')).toHaveText('11/18（三）')
  await expect(board(page).getByText('已發放 100 pt / 人')).toBeVisible()
  await expect(board(page).locator('li')).toHaveCount(2)
  await calendar(page).getByRole('button', { name: '回到今天' }).click()
  await page.getByRole('button', { name: '收起月曆' }).click()
  await expect(calendar(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: '展開月曆' })).toBeFocused()
  expect(await anchors()).toEqual(closed)
  expect(await hit()).toEqual([true, null])
  await seed(page, { ...assigned, roster: Array.from({ length: 25 }, (_, index) => studentIdOf(index + 1)),
    notes: Array.from({ length: 20 }, (_, id) => ({ id, text: `測試公告 ${id + 1}\n測試公告`, color: id % 6, rotation: 1 })) })
  await expect(board(page).locator('.ppt-board__note')).toHaveCount(20)
  const first = await page.locator(col).boundingBox()
  expect(first.y).toBeGreaterThanOrEqual(0)
  expect(first.y + first.height).toBeLessThanOrEqual(820)
  const scroll = board(page).locator('.ppt-work-scroll')
  await scroll.evaluate(element => { element.scrollTop = element.scrollHeight })
  expect(await scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  expect(await page.locator(col).boundingBox()).toEqual(first)
  const last = board(page).locator('.ppt-board__note').last()
  await expect(last).toContainText('測試公告 20')
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(gear(page)).toBeInViewport()
  await shot(page, '欄內捲到底')
  await gear(page).click()
  await expect(editor(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(gear(page)).toBeFocused()
  await info.attach('三點座標及欄框', { body: JSON.stringify({ closed, first, innerScroll: await scroll.evaluate(element => element.scrollTop) }), contentType: 'application/json' })
})

for (const width of [1024, 820, 390]) {
  test(`${width} 無水平捲動，值日生按鈕可操作`, async ({ page }) => {
    await open(page, width)
    await seed(page, assigned)
    await board(page).getByRole('button', { name: '重新設定' }).click()
    await expect(page.getByRole('textbox', { name: '值日生座號' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    if (width === 390) await shot(page, '窄寬-390')
  })
}

test('寬視窗內縮容器後依容器寬度堆疊', async ({ page }) => {
  await open(page, 1440, 900)
  await seed(page, assigned)
  await page.locator('.ppt-shell').evaluate(element => { element.style.maxWidth = '820px' })
  await expect(page.locator('.ppt-work-page')).toHaveCSS('flex-direction', 'column')
  await expect(board(page).getByRole('button', { name: '重新設定' })).toBeVisible()
})

const editor = page => page.getByRole('dialog', { name: '村莊布告欄' })
const row = (page, id) => editor(page).locator(`[data-board-row="${id}"]`)
const field = target => target.getByRole('textbox', { name: '公告內容' })
const save = target => target.getByRole('button', { name: '儲存', exact: true })
const remove = target => target.getByRole('button', { name: '移除', exact: true })

for (const existing of [false, true]) {
  test(`公告逐則修改、六色、狀態及${existing ? '有待送' : '空'}佇列不變`, async ({ page }) => {
    await open(page)
    if (existing) await page.evaluate(studentId => {
      const card = document.querySelector('.ppt-today-card')
      return window.__pptTest.workPage.setSubmissionStatus({ taskId: card.dataset.pptTask, studentId, status: 'on_time' })
    }, roster[0])
    await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName(existing ? '待送 1' : '已同步')
    const before = await queueSnapshot(page)
    expect(before.records).toHaveLength(Number(existing))
    await seed(page, { notes })
    await board(page).getByRole('button', { name: '一鍵建立' }).click()
    await seed(page, { notes })
    await board(page).getByRole('button', { name: '從現有選擇' }).click()
    await board(page).getByRole('button', { name: '測試職務' }).click()
    const seat = board(page).getByRole('textbox', { name: '值日生座號' })
    await seat.fill('3 12')
    await seat.press('Enter')
    await board(page).getByRole('button', { name: '發薪' }).click()
    await page.evaluate(() => window.__pptTest.board.settlePay())
    await board(page).getByRole('button', { name: '重新設定' }).click()
    await seat.fill('12')
    await seat.press('Enter')
    await gear(page).click({ timeout: 2500 })
    await expect(editor(page)).toBeVisible()
    const a = row(page, 'a')
    const b = row(page, 'b')
    const c = row(page, 'c')
    for (const target of [a, b, c]) await expect(save(target)).toBeDisabled()
    await b.getByRole('button', { name: '顏色', exact: true }).click()
    await expect(b.getByRole('button', { name: '杏', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await b.getByRole('button', { name: '薄荷', exact: true }).click()
    await expect(save(b)).toBeEnabled()
    await expect(save(a)).toBeDisabled()
    await expect(save(c)).toBeDisabled()
    await field(b).fill('週五交回條，記得簽名')
    await field(a).fill('明天帶彩色筆和剪刀')
    if (existing) await shot(editor(page), 'W13-逐則草稿')
    await save(b).click()
    await expect(b.getByText('儲存待送')).toBeVisible()
    await expect(b.getByText('已儲存')).toHaveCount(0)
    await expect(field(a)).toHaveValue('明天帶彩色筆和剪刀')
    await expect(save(a)).toBeEnabled()
    await expect(field(c)).toHaveValue(notes[2].text)
    if (existing) await shot(editor(page), 'W13-儲存待送')
    await page.evaluate(() => window.__pptTest.board.settleAnnouncement('b'))
    await expect(b.getByText('已儲存')).toBeVisible()
    if (existing) await shot(editor(page), 'W13-已儲存')
    await field(b).fill('週五交回條，請蓋章')
    await save(b).click()
    await page.evaluate(() => window.__pptTest.board.settleAnnouncement('b', '週五交回條，已簽名'))
    await expect(b.getByText('這一則剛被另一台裝置改過，你的修改沒有存')).toBeVisible()
    await expect(b.getByText('沒有存', { exact: true })).toBeVisible()
    await expect(field(b)).toHaveValue('週五交回條，已簽名')
    await expect(field(a)).toHaveValue('明天帶彩色筆和剪刀')
    if (existing) await shot(editor(page), 'W13-衝突')
    await editor(page).getByRole('textbox', { name: '新增公告' }).fill('測試新增公告')
    await editor(page).getByRole('button', { name: '新增', exact: true }).click()
    const added = editor(page).locator('[data-board-row]').last()
    await expect(field(added)).toHaveValue('測試新增公告')
    await expect(added.getByText('新增待送')).toBeVisible()
    if (existing) {
      await added.scrollIntoViewIfNeeded()
      await shot(editor(page), 'W13-新增待送')
    }
    const newId = await added.getAttribute('data-board-row')
    await page.evaluate(id => window.__pptTest.board.settleAnnouncement(id), newId)
    await expect(added.getByText('已儲存')).toBeVisible()
    await remove(c).click()
    await expect(c).toHaveCount(0)
    await expect(editor(page).getByText(/^移除待送：下週一校外教學/)).toBeVisible()
    if (existing) await shot(editor(page), 'W13-移除待送')
    await page.evaluate(() => window.__pptTest.board.settleAnnouncement('c'))
    await expect(editor(page).getByText('已移除', { exact: true })).toBeVisible()
    if (existing) await shot(editor(page), 'W13-已移除')
    await editor(page).getByRole('button', { name: '關掉', exact: true }).click()
    await expect(editor(page).getByText('已移除', { exact: true })).toHaveCount(0)
    await expect(page.locator('[data-sync-kind]')).toHaveAccessibleName(existing ? '待送 1' : '已同步')
    expect(await queueSnapshot(page)).toEqual(before)
  })
}

test('兩條關閉路徑、巢狀焦點、只捨棄草稿與空公告', async ({ page }) => {
  await open(page)
  await seed(page, assigned)
  await gear(page).click({ timeout: 2500 })
  await editor(page).getByRole('button', { name: '關閉' }).click()
  await expect(editor(page)).toHaveCount(0)
  await expect(gear(page)).toBeFocused()
  await gear(page).press('Enter')
  await page.keyboard.press('Escape')
  await expect(editor(page)).toHaveCount(0)
  await expect(gear(page)).toBeFocused()
  await gear(page).press('Enter')
  await field(row(page, 'a')).fill('明天帶彩色筆和剪刀')
  await editor(page).getByRole('textbox', { name: '新增公告' }).fill('測試未送公告')
  await editor(page).getByRole('button', { name: '關閉' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toHaveAccessibleName('還有 2 則沒儲存')
  await expect(page.locator('.ppt-dialog-backdrop').first()).toHaveAttribute('inert', '')
  for (const name of ['返回編輯', '捨棄並關閉', '返回編輯']) {
    await page.keyboard.press('Tab')
    await expect(confirm.getByRole('button', { name })).toBeFocused()
  }
  await shot(page, 'W13-關閉前問')
  await confirm.getByRole('button', { name: '返回編輯' }).click()
  await expect(field(row(page, 'a'))).toHaveValue('明天帶彩色筆和剪刀')
  await expect(editor(page).getByRole('textbox', { name: '新增公告' })).toHaveValue('測試未送公告')
  await page.keyboard.press('Escape')
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: '捨棄並關閉' }).click()
  await expect(editor(page)).toHaveCount(0)
  await expect(gear(page)).toBeFocused()
  await gear(page).press('Enter')
  await expect(field(row(page, 'a'))).toHaveValue(notes[0].text)
  await expect(editor(page).getByRole('textbox', { name: '新增公告' })).toHaveValue('')
  await page.keyboard.press('Escape')
  await seed(page, { ...assigned, notes: [] })
  await gear(page).press('Enter')
  await expect(editor(page).getByText('目前沒有公告')).toBeVisible()
  await shot(editor(page), 'W13-空公告')
})

test('月曆開著時可從鍵盤開 W13，關閉後焦點回齒輪且月曆仍展開', async ({ page }, info) => {
  await open(page)
  await seed(page, assigned)
  await page.getByRole('button', { name: '展開月曆' }).click()
  await calendar(page).getByRole('button').last().focus()
  await page.keyboard.press('Tab')
  await expect(gear(page)).toBeFocused()
  const gearBox = await gear(page).boundingBox()
  const calendarBox = await calendar(page).boundingBox()
  const hit = (x, y) => page.evaluate(([left, top]) => {
    const element = document.elementFromPoint(left, top)
    return { isDialog: Boolean(element?.closest('[data-ppt-dialog]')), inCalendar: Boolean(element?.closest('.ppt-journal__calendar')) }
  }, [x, y])
  await page.keyboard.press('Enter')
  await expect(editor(page)).toBeVisible({ timeout: 2500 })
  const panel = await editor(page).boundingBox()
  const overlap = [
    Math.max(calendarBox.x, panel.x) + 10,
    Math.max(calendarBox.y, panel.y) + 10,
  ]
  expect(overlap[0]).toBeLessThan(calendarBox.x + calendarBox.width)
  expect(overlap[1]).toBeLessThan(calendarBox.y + calendarBox.height)
  await expect.poll(() => hit(...overlap)).toEqual({ isDialog: true, inCalendar: false })
  await shot(page, 'W13-月曆仍開啟')
  await page.keyboard.press('Escape')
  await expect(gear(page)).toBeFocused()
  await expect(calendar(page)).toBeVisible()
  const gearCenter = [gearBox.x + gearBox.width / 2, gearBox.y + gearBox.height / 2]
  const gearHit = await hit(...gearCenter)
  expect(gearHit).toEqual({ isDialog: false, inCalendar: true })
  await info.attach('焦點與重疊座標', { body: JSON.stringify({ overlap, gearCenter, gearHit }), contentType: 'application/json' })
})

test('窄寬公告視窗操作尺寸與隱藏名稱符合定案，程式離開不攔截', async ({ page }) => {
  await open(page, 390)
  await seed(page, assigned)
  await gear(page).click()
  const dialog = editor(page)
  await expect(dialog).toBeVisible()
  await row(page, 'a').getByRole('button', { name: '顏色', exact: true }).click()
  const geometry = await dialog.evaluate(element => ({
    dimensions: [...element.querySelectorAll('button, textarea')].map(node => {
      const { height, width } = node.getBoundingClientRect()
      return [width, height, parseFloat(getComputedStyle(node).fontSize)]
    }),
    overflowing: [...element.querySelectorAll('div, button')].filter(node => node.scrollWidth > node.clientWidth).length,
    copy: [...element.querySelectorAll('[aria-label], [placeholder], [title]')]
      .flatMap(node => ['aria-label', 'placeholder', 'title'].map(key => node.getAttribute(key)).filter(Boolean)),
  }))
  expect(geometry.dimensions.every(([width, height, font]) => width >= 44 && height >= 44 && font >= 12)).toBe(true)
  expect(geometry.overflowing).toBe(0)
  expect([...new Set(geometry.copy)]).toEqual(['關閉', '公告內容', '顏色'])
  await expect(row(page, 'a').getByRole('group', { name: '顏色' }).getByRole('button')).toHaveText(['白', '淡藍', '杏', '薄荷', '米', '淺藍'])
  await shot(page, 'W13-窄寬-390')
  await field(row(page, 'a')).fill('測試草稿')
  await page.evaluate(() => window.__pptTest.shell.navigate('map'))
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
})

test('沒有布告欄測試注入也可開關 W13，首次值日設定仍停用且佇列不變', async ({ page }) => {
  await open(page)
  const before = await queueSnapshot(page)
  await gear(page).click()
  const dialog = page.getByRole('dialog', { name: '村莊布告欄' })
  await expect(dialog.getByText('目前沒有公告')).toBeVisible()
  await dialog.getByRole('button', { name: '關閉' }).click()
  await expect(gear(page)).toBeFocused()
  await expect(board(page).getByRole('button', { name: '一鍵建立' })).toBeDisabled()
  await expect(board(page).getByRole('button', { name: '從現有選擇' })).toBeDisabled()
  await expect(board(page).getByText('目前沒有公告')).toBeVisible()
  expect(await queueSnapshot(page)).toEqual(before)
})

test('常駐說明：新增公告沒有提示字，仍可用原標籤編輯', async ({ page }) => {
  await open(page)
  await seed(page, assigned)
  await gear(page).click()
  const dialog = editor(page)
  const field = dialog.getByRole('textbox', { name: '新增公告', exact: true })
  await expect(field).toHaveAccessibleName('新增公告')
  await expect(field).not.toHaveAttribute('placeholder')
  await shot(page, '布告欄設定-新增公告')
  await field.fill('測試新公告')
  await expect(dialog.getByRole('button', { name: '新增', exact: true })).toBeEnabled()
})
