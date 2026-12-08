import { Buffer } from 'node:buffer'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import ExcelJS from 'exceljs'
import { button, DEMO_ROWS, DEMO_SCOPE, enter, NOW, row } from './passport-fixture.js'

const images = process.env.PPT_WEALTH_SCREENSHOTS
const origin = process.env.PPT_BACKEND_ORIGIN
const allowBlobProof = process.env.PPT_WEALTH_BLOB_PROOF === '1'
const classRow = DEMO_ROWS.find(entry => entry.entity === 'class')
const periods = row('setting', { key: 'semesterPeriods' }, { value: {
  midterm: { start: '2026-09-01', end: '2026-11-06' },
  final: { start: '2026-11-09', end: '2027-01-20' },
} })
const values = DEMO_ROWS.filter(entry => entry.entity === 'student').map(({ key, value }) => {
  const number = value.seat_number
  const round = points => Math.round(points / 10) * 10
  const all = number === 1 ? 1560 : round(400 + ((number * 389) % 1200))
  return { key, number, name: value.name, all,
    balance: number === 1 ? 1280 : all - ((number * 53) % 7) * 40,
    midterm: number === 1 ? 620 : round(all * 0.42),
    final: number === 1 ? 380 : round(all * 0.23),
  }
})
const accounts = values.map(({ key, all, balance }) => row('account', key, { balance, total_earned: all }, 2))
const classSequence = 10

function ledgerEntry(key, suffix, amount, kind, effective_at, earned_delta = amount) {
  return { ...key, transaction_id: `${key.student_id}-${suffix}`, class_seq: null, origin: 'migration',
    amount, kind, earned_delta, effective_at, occurred_at: effective_at ?? NOW }
}

const transactions = values.flatMap(({ key, all, balance, midterm, final }) => [
  ledgerEntry(key, 'mid', midterm, 'legacy_general', '2026-08-31T16:00:00Z'),
  ledgerEntry(key, 'final', final, 'legacy_general', '2026-11-08T16:00:00Z'),
  ledgerEntry(key, 'opening', all - midterm - final, 'migration_opening_adjustment', null),
  ledgerEntry(key, 'purchase', balance - all, 'shop_purchase', '2026-11-08T16:00:00Z', 0),
])

async function open(page) {
  await revealWorkFunctions(page)
  const opener = button(page.locator('.ppt-work-topbar'), '財富榜')
  await opener.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '財富榜' })
  await expect(dialog).toBeVisible()
  return { dialog, opener }
}

async function seed(page, width, withPeriods = true) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 820 })
  await enter(page, { rows: [], effects: [], operations: [] })
  await page.evaluate(data => window.__pptTest.passport.load(data), {
    rows: withPeriods ? [...accounts, periods] : accounts, transactions, seq: classSequence,
  })
  return open(page)
}

function expected(mode) {
  // 以大於自己的筆數推算名次，獨立於畫面排序後逐列推進名次的做法。
  const entries = values.map(value => ({
    ...value, points: value[mode], rank: 1 + values.filter(other => other[mode] > value[mode]).length,
  }))
  return entries.sort((a, b) => a.rank - b.rank || a.number - b.number)
}

async function checkBoard(dialog, mode, label) {
  const entries = expected(mode)
  const count = entries.length
  const points = entries.reduce((sum, entry) => sum + entry.points, 0).toLocaleString('zh-TW')
  await expect(dialog.locator('.ppt-wealth__summary')).toHaveText(`${count} 位村民・${label}加分合計 ${points} 積分`)
  await expect(dialog.getByRole('columnheader')).toHaveText(
    mode === 'all' ? ['名次', '村民', '餘額', label + '加分'] : ['名次', '村民', label + '加分'],
  )
  const rendered = await dialog.locator('tbody tr').evaluateAll(rows => rows.map(row => [
    Number(row.dataset.rank),
    row.querySelector('th strong').textContent,
    Number(row.cells[row.cells.length - 1].querySelector('strong').textContent.replaceAll(',', '')),
    row.cells.length === 4 ? Number(row.cells[2].textContent.replaceAll(',', '')) : null,
  ]))
  expect(rendered).toEqual(entries.map(({ rank, name, points, balance }) => [rank, name, points, mode === 'all' ? balance : null]))
}

async function picture(page, dialog, state) {
  const measurement = await dialog.evaluate(panel => {
    const box = element => {
      return [element.offsetWidth, element.offsetHeight]
    }
    const overflow = element => Math.max(0, element.scrollWidth - element.clientWidth)
    const text = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT)
    const sizes = []
    while (text.nextNode()) {
      const node = text.currentNode
      if (node.textContent.trim() && node.parentElement.getClientRects().length) {
        sizes.push(parseFloat(getComputedStyle(node.parentElement).fontSize))
      }
    }
    return {
      dialog: box(panel), avatar: box(panel.querySelector('.ppt-avatar')), row: box(panel.querySelector('tbody tr')),
      horizontalOverflow: [document.documentElement, panel, ...panel.querySelectorAll('.ppt-dialog__body, .ppt-wealth__list')]
        .map(overflow),
      minimumText: Math.min(...sizes),
      controls: [...panel.querySelectorAll('button, [role="radio"]')].map(box),
    }
  })
  expect(measurement.horizontalOverflow).toEqual([0, 0, 0, 0])
  expect(measurement.minimumText).toBeGreaterThanOrEqual(12)
  expect(measurement.controls.filter(([width, height]) => width < 44 || height < 44)).toEqual([])
  expect(measurement.avatar).toEqual(state.startsWith('390') ? [0, 0] : [40, 40])
  if (!images) return
  await mkdir(images, { recursive: true })
  await page.screenshot({ path: join(images, state + '.png'), animations: 'disabled' })
  await writeFile(join(images, state + '.json'), JSON.stringify(measurement, null, 2))
}

async function checkDownload(page, dialog, mode, filename) {
  const downloadPromise = page.waitForEvent('download', { timeout: 6000 })
  await button(dialog, '匯出').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe(filename)
  const workbook = new ExcelJS.Workbook()
  const failure = await download.failure()
  let bytes
  if (failure === 'canceled' && allowBlobProof) {
    // 有些執行環境允許觸發下載，但 Chromium 不能把檔案寫到磁碟。讀取同一下載事件指向的來源。
    test.info().annotations.push({ type: 'T112-SKIP', description: 'Chromium 寫檔取消，從下載事件的 Blob 讀回驗證。' })
    const data = await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], download.url())
    bytes = Buffer.from(data)
    await workbook.xlsx.load(bytes)
  } else {
    expect(failure).toBeNull()
    await workbook.xlsx.readFile(await download.path())
  }
  const sheet = workbook.getWorksheet('財富榜')
  expect(sheet.columnCount).toBe(5)
  expect(sheet.rowCount).toBe(values.length + 3)
  expect(sheet.getCell('A1').value).toContain(filename.split('_財富榜')[0])
  expect(sheet.getRow(3).values.slice(1)).toEqual(['名次', '座號', '姓名', '總累計點數', '目前餘額'])
  expect(sheet.getRows(4, values.length).map(row => row.values.slice(1))).toEqual(
    expected(mode).map(({ rank, number, name, points, balance }) => [rank, number, name, points, balance]),
  )
  if (images && bytes) await writeFile(join(images, filename), bytes)
  else if (images) await download.saveAs(join(images, filename))
}

test('頁首開榜，鍵盤切三期、逐列對帳、下載三份 Excel 並歸還焦點', async ({ page }) => {
  const { dialog, opener } = await seed(page, 1180)
  const radios = dialog.getByRole('radio')
  await expect(radios).toHaveCount(3)
  await expect(radios.first()).toBeChecked()
  await checkBoard(dialog, 'all', '累計')
  await picture(page, dialog, '1180-累計')
  await checkDownload(page, dialog, 'all', '測試班_累計_財富榜.xlsx')
  await expect(button(dialog, '匯出')).toBeEnabled()
  await button(dialog, '關閉').focus()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('radio', { name: '累計' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(dialog.getByRole('radio', { name: '期中' })).toBeChecked()
  await checkBoard(dialog, 'midterm', '期中')
  await picture(page, dialog, '1180-期中')
  await page.keyboard.press('Tab')
  const list = dialog.getByRole('region', { name: '財富榜名單' })
  await expect(list).toBeFocused()
  await page.keyboard.press('PageDown')
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await checkDownload(page, dialog, 'midterm', '測試班_期中_2026-09-01_2026-11-06_財富榜.xlsx')
  await dialog.getByRole('radio', { name: '期末' }).click()
  await expect(dialog.getByRole('radio', { name: '期末' })).toBeChecked()
  await checkBoard(dialog, 'final', '期末')
  await picture(page, dialog, '1180-期末')
  await checkDownload(page, dialog, 'final', '測試班_期末_2026-11-09_2027-01-20_財富榜.xlsx')
  for (const entry of values) {
    expect(entry.midterm).toBeLessThanOrEqual(entry.all)
    expect(entry.final).toBeLessThanOrEqual(entry.all)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  // 新頁首把財富榜收進「更多功能」選單，從選單開的視窗關閉後焦點回到「更多功能」（同 shop.spec.js 390 回焦）。
  await expect(opener).toHaveCount(0)
  await expect(button(page.locator('.ppt-work-topbar'), '更多功能')).toBeFocused()
})

test('沒有學期區間時直接顯示累計', async ({ page }) => {
  const { dialog } = await seed(page, 1180, false)
  await checkBoard(dialog, 'all', '累計')
  await expect(dialog.getByRole('radiogroup')).toHaveCount(0)
  await picture(page, dialog, '1180-沒有區間')
})

test('390 寬保留四欄，收起頭像，表格與頁面沒有橫向溢出', async ({ page }) => {
  const { dialog } = await seed(page, 390)
  await checkBoard(dialog, 'all', '累計')
  await expect(dialog.locator('.ppt-avatar').first()).toBeHidden()
  await picture(page, dialog, '390-累計')
})

test('受控讀取回應供應財富榜，切換及匯出不送操作', async ({ page, context }) => {
  test.skip(!origin, '需指定本機受控讀取入口')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  const reads = []
  const writes = []
  const body = {
    server_time: NOW, class_id: DEMO_SCOPE.classId, class_seq: classSequence,
    rows: [...DEMO_ROWS.filter(entry => entry.entity !== 'account'), ...accounts, periods],
    legacy_effects: [], payroll: [], agent_batches: [],
  }
  await context.route(origin + '/api/v2/**', async route => {
    const path = new URL(route.request().url()).pathname
    reads.push(path)
    if (path === '/api/v2/read/classes') return route.fulfill({ json: { server_time: NOW, classes: [{
      class_id: DEMO_SCOPE.classId, class_seq: classSequence, rev: classRow.rev, value: classRow.value, last_export_at: null,
    }] } })
    if (path === '/api/v2/read/state') return route.fulfill({ json: { ...body,
      transactions: { items: transactions, next: null }, operations: { items: [], next: null },
    } })
    if (path === '/api/v2/read/changes') {
      const since_seq = route.request().postDataJSON().since_seq
      return route.fulfill({ json: { ...body, since_seq, full: false, transactions, operations: [] } })
    }
    writes.push(path)
    return route.abort()
  })
  await enter(page, { rows: [], effects: [], operations: [], token: 'a'.repeat(64) })
  const { dialog } = await open(page)
  await expect(dialog.getByRole('radio', { name: '期中' })).toBeVisible()
  await dialog.getByRole('radio', { name: '期中' }).click()
  await checkBoard(dialog, 'midterm', '期中')
  await checkDownload(page, dialog, 'midterm', '測試班_期中_2026-09-01_2026-11-06_財富榜.xlsx')
  expect(reads.some(path => ['/api/v2/read/state', '/api/v2/read/changes'].includes(path))).toBe(true)
  expect(writes).toEqual([])
})
import { revealWorkFunctions } from './work-menu-fixture.js'
