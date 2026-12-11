import { mkdir, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'
import { button, compact, DEMO_SCOPE, enter, FIRST, NOW, openCard, passport, queue, SIZE, tab, taskRow } from './passport-fixture.js'
import { bank, captureRequest, itemRow, loadPassbook, ruleName, rules, seed, transactions, wallet } from './passbook-fixture.js'

const images = process.env.PPT_PASSBOOK_SCREENSHOTS
const origin = process.env.PPT_BACKEND_ORIGIN
const ledgerRow = (page, key) => passport(page).locator('[data-transaction-id="' + key + '"]')
const book = page => passport(page).getByRole('tabpanel', { name: '存摺與操作' })
const bankTab = page => tab(page, '存摺與操作')
const usedItem = page => passport(page).locator('li[data-item-id="sky-a"]')

test.use({ timezoneId: 'Asia/Taipei' })

async function start(page, patch) {
  await enter(page, patch)
  await loadPassbook(page, patch)
  await openCard(page)
  await bankTab(page).click()
  await expect(ledgerRow(page, 'manual')).toBeVisible()
}

async function picture(page, state, full = false) {
  if (!images) return
  await mkdir(images, { recursive: true })
  const { width, height } = page.viewportSize()
  const stem = join(images, width + '-' + state)
  await page.screenshot({ path: stem + '.png', animations: 'disabled' })
  if (!full) return
  const style = await page.addStyleTag({ content: `
    .ppt-dialog--l:has(.ppt-passport) { height: auto; max-height: none; }
    .ppt-dialog-backdrop:has(.ppt-passport) { position: absolute; bottom: auto; display: block; }
    .ppt-dialog--l:has(.ppt-passport) { margin-inline: auto; }
    .ppt-dialog__body:has(.ppt-passport), .ppt-passport-side, .ppt-passport-main, .ppt-passport-columns { overflow: visible; max-height: none; }
  ` })
  await page.setViewportSize({ width, height: Math.max(height, await passport(page).evaluate(node => node.scrollHeight + 40)) })
  await passport(page).screenshot({ path: stem + '-全內容.png', animations: 'disabled' })
  await page.setViewportSize({ width, height })
  await style.evaluate(node => node.remove())
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬存摺、期間、修正、精確作業與背包落點、未建成', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await start(page)
    await expect(ledgerRow(page, 'buy-unmatched').locator('.ppt-passbook-balance')).toHaveText('54')
    await expect(book(page).getByRole('button', { name: '去改繳交狀態' })).toHaveCount(2)
    await expect(book(page).getByRole('button', { name: '退貨', exact: true })).toHaveCount(0)
    await expect(book(page).getByText('已作廢', { exact: false })).toBeVisible()
    await expect(book(page).getByText('更正：原本 +20，改成 +14（測試更正原因）')).toBeVisible()
    await picture(page, '存摺', true)
    await book(page).getByText('教室（加 1、扣 0）').click()
    await expect(button(book(page), '整理畫具 +5')).toBeVisible()
    await picture(page, '規則收展')
    const amount = book(page).getByRole('textbox', { name: '金額', exact: true })
    const send = button(book(page), '送出')
    await expect(send).toBeDisabled()
    await amount.fill('-100001')
    await expect(send).toBeDisabled()
    await picture(page, '手動無效')
    await amount.fill('-10')
    await expect(send).toBeEnabled()
    await picture(page, '手動有效')
    await button(book(page), '期中').click()
    await expect(book(page).getByText('期中區間淨加減分 -10')).toBeVisible()
    await picture(page, '期中')
    await button(book(page), '期末').click()
    await expect(book(page).getByText('期末區間淨加減分 -46')).toBeVisible()
    await picture(page, '期末')
    await button(book(page), '全部').click()
    const correct = button(ledgerRow(page, 'manual'), '更正')
    await correct.click()
    await expect(compact(page)).toHaveAccessibleName('修正交易紀錄')
    await expect(compact(page).getByRole('textbox', { name: '修正後金額' })).toHaveValue('14')
    await compact(page).getByRole('textbox', { name: '修正後金額' }).fill('0')
    await expect(compact(page).getByText('差額 -14')).toBeVisible()
    await picture(page, '修正交易')
    await page.keyboard.press('Escape')
    await expect(correct).toBeFocused()
    await button(ledgerRow(page, 'direct'), '去改繳交狀態').click()
    await expect(button(taskRow(page, 'math'), '缺交')).toBeFocused()
    expect((await queue(page)).pending).toHaveLength(0)
    await bankTab(page).click()
    await button(ledgerRow(page, 'indirect'), '去改繳交狀態').click()
    await expect(button(taskRow(page, 'history'), '缺交')).toBeFocused()
    await bankTab(page).click()
    await button(ledgerRow(page, 'buy'), '去背包').click()
    const restore = button(usedItem(page), '復原使用')
    await expect(restore).toBeFocused()
    await expect(usedItem(page)).toBeInViewport({ ratio: 0.95 })
    await expect(passport(page).locator('li[data-item-id="sky-legacy"] button')).toHaveCount(0)
    await picture(page, '復原使用', true)
    await page.evaluate(() => window.__pptTest.passport.lock())
    await expect(restore).toBeDisabled()
    await expect(correct).toBeDisabled()
    await expect(button(ledgerRow(page, 'direct'), '退回這筆')).toBeDisabled()
    await expect(amount).toBeDisabled()
    await expect(button(book(page), ruleName + ' +10')).toBeDisabled()
    expect((await queue(page)).pending).toHaveLength(0)
    await bankTab(page).scrollIntoViewIfNeeded()
    await picture(page, '沒有建成', true)
    if (images) await writeFile(join(images, width + '-無障礙樹.txt'), await passport(page).ariaSnapshot())
    await page.keyboard.press('Escape')
    await openCard(page, 2)
    await bankTab(page).click()
    await expect(book(page).getByText('尚無交易紀錄')).toBeVisible()
    await picture(page, '空表')
  })
}

for (const [width, height] of SIZE) {
  test(width + ' 寬存摺控制尺寸、對比、放大及捲軸', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await start(page)
    const rows = []
    for (const zoom of [1, 1.25]) {
      await page.setViewportSize({ width: Math.floor(width / zoom), height: Math.floor(height / zoom) })
      for (const scrollbar of [false, true]) {
        const style = scrollbar && await page.addStyleTag({ content: '.ppt-passport-columns, .ppt-passport-main, .ppt-passport-side { scrollbar-gutter: stable } ::-webkit-scrollbar { width: 17px; height: 17px }' })
        const data = await book(page).evaluate(panel => {
          const colors = color => color.match(/[\d.]+/g).slice(0, 3).map(Number).map(channel => {
            const c = channel / 255
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
          })
          const luminance = color => colors(color).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
          const targets = [...panel.querySelectorAll('button, input, summary')].filter(node => node.getClientRects().length)
          const controls = targets.map(element => {
            const css = getComputedStyle(element)
            let background = css.backgroundColor
            for (let node = element.parentElement; background === 'rgba(0, 0, 0, 0)' && node; node = node.parentElement) {
              background = getComputedStyle(node).backgroundColor
            }
            const { width, height } = element.getBoundingClientRect()
            const ratio = [luminance(background), luminance(css.color)].sort((a, b) => b - a)
            return { label: element.textContent.trim() || element.getAttribute('aria-label') || element.placeholder,
              quickAction: element.matches('section[aria-label="快速操作"] button'),
              width, height, font: parseFloat(css.fontSize), contrast: (ratio[0] + 0.05) / (ratio[1] + 0.05) }
          })
          const main = panel.closest('.ppt-passport-main')
          const columns = main.parentElement
          const scroll = [panel.querySelector('.ppt-passbook-table'), main, columns].map(node => [node.clientWidth, node.scrollWidth])
          const shell = panel.closest('.ppt-dialog__body')
          const shellStyle = getComputedStyle(shell)
          return { controls, scroll, columns: getComputedStyle(columns).display,
            shellWidth: shell.clientWidth - parseFloat(shellStyle.paddingLeft) - parseFloat(shellStyle.paddingRight),
            passbookWidth: panel.querySelector('.ppt-passbook').clientWidth }
        })
        expect(data.columns).toBe(data.shellWidth < 600 ? 'block' : 'grid')
        for (const [client, scroll] of data.scroll) expect(scroll).toBeLessThanOrEqual(client + 1)
        expect(await book(page).locator('button, input, summary').evaluateAll(undersizedControls)).toEqual([])
        const quickActions = data.controls.filter(control => control.quickAction)
        expect(quickActions.length).toBeGreaterThan(0)
        for (const control of quickActions) expect(control.height, control.label).toBe(36)
        for (const control of data.controls) {
          expect(control.font, control.label).toBeGreaterThanOrEqual(12)
          expect(control.contrast, control.label).toBeGreaterThanOrEqual(4.5)
        }
        rows.push({ zoom, scrollbar, ...data })
        if (style) await style.evaluate(node => node.remove())
      }
    }
    if (images) {
      await mkdir(images, { recursive: true })
      await writeFile(join(images, width + '-尺寸.json'), JSON.stringify(rows, null, 2))
    }
  })
}

function connect(context, warningsFor) {
  test.skip(!origin, '需指定本機受控收據入口')
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  return captureRequest(context, origin, warningsFor)
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬復原使用及退貨等本筆成立，維持同名道具隔離', async ({ page, context }) => {
    const backend = await connect(context)
    await page.setViewportSize({ width, height })
    await start(page, { token: 'a'.repeat(64) })
    await button(ledgerRow(page, 'buy'), '去背包').click()
    const live = passport(page).locator('.ppt-passport-side [aria-live="polite"]')
    await expect(live).toBeEmpty()
    backend.reject(op => op.type === 'op.undo' && op.payload.target_op_id === 'op-use' ?
      { code: 'UNDO_CONFLICT', current: { reason: 'item_state_changed', value: { status: 'used' } } } : null)
    await button(usedItem(page), '復原使用').click()
    await expect(live.getByText(wallet + ' · 沒存成')).toBeVisible()
    await expect(usedItem(page)).toBeVisible()
    await picture(page, '復原拒絕')
    backend.reject(null)
    const arrived = backend.hold()
    await button(usedItem(page), '復原使用').click()
    await expect(passport(page).getByText(wallet + ' · 復原待送')).toBeVisible()
    await expect(usedItem(page)).toBeVisible()
    await expect(button(ledgerRow(page, 'buy'), '退貨')).toHaveCount(0)
    await expect(compact(page)).toHaveCount(0)
    await arrived
    expect(backend.submitted).toHaveLength(2)
    const operation = backend.submitted.at(-1)
    expect(operation.type).toBe('op.undo')
    expect(operation.payload.target_op_id).toBe('op-use')
    expect(operation.payload).not.toHaveProperty('expect_effective_amount')
    await picture(page, '復原待送')
    backend.release()
    await expect(passport(page).getByText('已復原：' + wallet)).toBeVisible()
    await expect(usedItem(page)).toHaveCount(0)
    await expect(ledgerRow(page, 'use').locator('xpath=following-sibling::*[1]')).toContainText('復原使用：' + wallet + '回到背包')
    const giveBack = button(ledgerRow(page, 'buy'), '退貨')
    await expect(giveBack).toBeEnabled()
    await picture(page, '復原使用後', true)
    await picture(page, '退貨前')
    const returning = backend.hold()
    await giveBack.click()
    await expect(giveBack).toBeDisabled()
    await returning
    expect(backend.submitted.at(-1)).toMatchObject({ type: 'op.undo', payload: { target_op_id: 'op-buy' } })
    await picture(page, '退貨待送')
    backend.release()
    await expect(ledgerRow(page, 'buy')).toContainText('已退回')
    await expect(giveBack).toHaveCount(0)
    await picture(page, '退貨成立')
  })
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬手動、規則版本重確認、更正與退扣分逐筆送出，提交狀態維持', async ({ page, context }) => {
    await page.setViewportSize({ width, height })
    const backend = await connect(context)
    await start(page, { token: 'a'.repeat(64) })
    const manual = book(page).getByRole('textbox', { name: '金額', exact: true })
    const results = passport(page).locator('.ppt-passport-main > [aria-live="polite"]')
    const ruleNotice = book(page).locator('.ppt-passbook-rule-notice[aria-live="polite"]')
    await expect(results).toBeEmpty()
    await expect(ruleNotice).toBeEmpty()
    await manual.fill('-9')
    const manualArrived = backend.hold()
    await manual.press('Enter')
    await manualArrived
    await expect(results.getByText('手動調整 · 待送')).toBeVisible()
    await picture(page, '手動待送')
    backend.release()
    await expect.poll(() => backend.submitted.length).toBe(1)
    expect(backend.submitted[0]).toMatchObject({ type: 'points.adjust', payload: { student_id: FIRST, amount: -9 } })
    expect(backend.submitted[0].payload).not.toHaveProperty('reason')
    await expect(book(page).getByText('手動調整', { exact: true }).last()).toBeVisible()
    backend.reject(op => op.type === 'points.apply_rule' && op.payload.rule_version === 1 ?
      { code: 'RULE_VERSION_STALE', current: { rev: 2, value: { amount: 12 } } } : null)
    const ruleArrived = backend.hold()
    await button(book(page), ruleName + ' +10').click()
    await ruleArrived
    backend.replaceRule({ ...rules[0], rev: 2, value: { ...rules[0].value, amount: 12 } })
    backend.release()
    await expect(ruleNotice.getByText('這條規則剛被改過')).toBeVisible()
    expect(backend.submitted.at(-1)).toMatchObject({ type: 'points.apply_rule', payload: { rule_id: 'club-plus', rule_version: 1 } })
    await picture(page, '規則重確認')
    await button(book(page), '照新的記').click()
    await expect(book(page).getByText('已記：' + ruleName + ' +12')).toBeVisible()
    expect(backend.submitted.at(-1)).toMatchObject({ type: 'points.apply_rule', payload: { rule_id: 'club-plus', rule_version: 2 } })
    await picture(page, '規則已記')
    await button(ledgerRow(page, 'manual'), '更正').click()
    await compact(page).getByRole('textbox', { name: '修正後金額' }).fill('0')
    await button(compact(page), '更正').click()
    await expect(compact(page)).toHaveCount(0)
    await expect.poll(() => backend.submitted.at(-1).type).toBe('tx.correct')
    expect(backend.submitted.at(-1)).toMatchObject({ type: 'tx.correct', payload: { transaction_id: 'manual', expect_effective_amount: 14, new_amount: 0 } })
    await expect(ledgerRow(page, 'manual').locator('xpath=following-sibling::*[last()]')).toContainText('更正：原本 +14，改成 0')
    backend.reject(op => op.type === 'tx.correct' ? { code: 'STALE_STATE' } : null)
    await button(ledgerRow(page, 'manual'), '更正').click()
    await compact(page).getByRole('textbox', { name: '修正後金額' }).fill('2')
    await button(compact(page), '更正').click()
    await expect(passport(page).getByText('更正 · 沒存成', { exact: false })).toBeVisible()
    await picture(page, '修正失敗')
    backend.reject(null)
    const refund = button(ledgerRow(page, 'direct'), '退回這筆')
    await refund.click()
    await expect(ledgerRow(page, 'direct')).toContainText('已退回')
    expect(backend.submitted.at(-1)).toMatchObject({ type: 'tx.reverse', payload: { transaction_id: 'direct', expect_effective_amount: -20 } })
    await button(ledgerRow(page, 'direct'), '去改繳交狀態').click()
    await expect(button(taskRow(page, 'math'), '缺交')).toHaveAttribute('aria-pressed', 'true')
  })
}

async function installConflict(page, operation, current) {
  const op_id = 'rejected-' + operation.payload.target_op_id
  await page.evaluate(({ operation, receipt }) => window.__pptTest.passport.rejectUndo(operation, receipt), {
    operation: { ...operation, op_id }, receipt: { op_id, status: 'rejected', code: 'UNDO_CONFLICT', current },
  })
}

test('規則連續改版各自重確認，停用後收起重送路徑', async ({ page, context }) => {
  const backend = await connect(context)
  await start(page, { token: 'a'.repeat(64) })
  const previous = rules[0]
  const update = (rev, amount, disabled = false) => {
    backend.replaceRule({ ...previous, rev, value: { ...previous.value, amount, disabled } })
    backend.reject(operation => operation.type === 'points.apply_rule' ? {
      code: disabled ? 'ENTITY_INACTIVE' : 'RULE_VERSION_STALE', current: { rev, value: { amount } },
    } : null)
    backend.release()
  }

  const first = backend.hold()
  await button(book(page), ruleName + ' +10').click()
  await first
  update(2, 12)
  await expect(book(page).getByText(ruleName + '：+10 改成 +12')).toBeVisible()

  const second = backend.hold()
  await button(book(page), '照新的記').click()
  await second
  update(3, 14)
  await expect(book(page).getByText(ruleName + '：+12 改成 +14')).toBeVisible()

  const third = backend.hold()
  await button(book(page), '照新的記').click()
  await third
  update(4, 14, true)
  await expect(button(book(page), '照新的記')).toHaveCount(0)
  await expect(button(book(page), ruleName + ' +14')).toHaveCount(0)
  await expect(passport(page).getByText(ruleName + ' · 沒存成').last()).toBeVisible()
  expect(backend.submitted.map(operation => operation.payload.rule_version)).toEqual([1, 2, 3])
})

test('撤不了小框逐條收起已不成立的道具路徑', async ({ page }) => {
  await start(page)
  await installConflict(page, { type: 'op.undo', payload: { target_op_id: 'op-buy' } }, { reason: 'item_state_changed' })
  const trigger = button(book(page), '購買：' + wallet + ' · 這一筆撤不了')
  await loadPassbook(page, { rows: [...seed.rows, { ...itemRow('held'), rev: 3 }] })
  await expect(button(ledgerRow(page, 'buy'), '退貨')).toBeVisible()
  await trigger.click()
  await expect(button(compact(page), '去復原使用')).toHaveCount(0)
  await expect(button(compact(page), '手動加回')).toBeVisible()
  await page.keyboard.press('Escape')
  await loadPassbook(page, { rows: [...seed.rows, { ...itemRow('returned'), rev: 4 }] })
  await expect(button(ledgerRow(page, 'buy'), '退貨')).toHaveCount(0)
  await trigger.click()
  await expect(button(compact(page), '去復原使用')).toHaveCount(0)
  await expect(button(compact(page), '手動加回')).toHaveCount(0)
  expect((await queue(page)).pending).toHaveLength(0)
})

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬撤不了道具兩條路前往同件背包及手動預填，離開不產生操作', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await start(page)
    await installConflict(page, { type: 'op.undo', payload: { target_op_id: 'op-buy' } }, { reason: 'item_state_changed' })
    const conflict = button(book(page), '購買：' + wallet + ' · 這一筆撤不了')
    await conflict.click()
    await picture(page, '道具撤不了')
    await button(compact(page), '去復原使用').click()
    await expect(button(usedItem(page), '復原使用')).toBeFocused()
    await conflict.click()
    await button(compact(page), '手動加回').click()
    const amount = book(page).getByRole('textbox', { name: '金額', exact: true })
    await expect(amount).toBeFocused()
    await expect(amount).toHaveValue('40')
    await expect(book(page).getByRole('textbox', { name: '原因', exact: true })).toHaveValue('購買：' + wallet)
    await picture(page, '手動加回落點')
    expect((await queue(page)).pending).toHaveLength(0)
  })
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬撤不了先定位並帶有效額，退回後另記只帶原摘要', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await start(page)
    await installConflict(page, { type: 'op.undo', payload: { target_op_id: 'op-change' } },
      { reason: 'tx_changed_later', transaction_id: 'manual', effective_amount: 14 })
    const trigger = button(book(page), '測試加分 · 這一筆撤不了')
    await button(book(page), '期中').click()
    await trigger.click()
    await button(compact(page), '再更正一次').click()
    await expect(compact(page).getByRole('textbox', { name: '修正後金額' })).toHaveValue('14')
    await picture(page, '再更正落點')
    await page.keyboard.press('Escape')
    await expect(button(book(page), '全部')).toHaveAttribute('aria-pressed', 'true')
    await loadPassbook(page, { seq: 11, transactions: [...transactions, {
      ...transactions.find(tx => tx.transaction_id === 'change'), transaction_id: 'reversed',
      kind: 'reversal', class_seq: 11, amount: -14, earned_delta: -14,
    }], rows: [...seed.rows, bank(40, 3)] })
    await expect(ledgerRow(page, 'manual')).toContainText('已退回')
    await trigger.click()
    await button(compact(page), '另記調整').click()
    const amount = book(page).getByRole('textbox', { name: '金額', exact: true })
    await expect(amount).toBeFocused()
    await expect(amount).toHaveValue('')
    await expect(book(page).getByRole('textbox', { name: '原因', exact: true })).toHaveValue('測試加分')
    await picture(page, '另記調整落點')
    expect((await queue(page)).pending).toHaveLength(0)
  })
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬撤不了繳交狀態可切回全部並停在原本有效扣分', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await start(page)
    await installConflict(page, { type: 'op.undo', payload: { target_op_id: 'op-direct' } },
      { reason: 'basis_changed', value: { status: 'missing' } })
    await tab(page, '任務').click()
    await button(passport(page), '數學習作 p.12 · 這一筆撤不了').click()
    await button(compact(page), '去退扣分').click()
    await expect(bankTab(page)).toHaveAttribute('aria-selected', 'true')
    await expect(ledgerRow(page, 'direct')).toBeFocused()
    await expect(button(ledgerRow(page, 'direct'), '退回這筆')).toBeEnabled()
    await picture(page, '退扣分落點')
    expect((await queue(page)).pending).toHaveLength(0)
  })
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬更正開框後的有效額異動使原稿停送', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await start(page)
    await button(ledgerRow(page, 'manual'), '更正').click()
    const latest = transactions.find(tx => tx.transaction_id === 'change')
    await loadPassbook(page, { seq: 11, rows: [...seed.rows, bank(53, 3)], transactions: [
      ...transactions, { ...latest, transaction_id: 'foreign-adjust', class_seq: 11, amount: -1, earned_delta: -1 },
    ] })
    await compact(page).getByRole('textbox', { name: '修正後金額' }).fill('20')
    const save = button(compact(page), '更正')
    await save.click()
    await expect(compact(page).getByRole('alert')).toHaveText('資料已更新，請核對變更。')
    await expect(save).toBeDisabled()
    expect((await queue(page)).pending).toHaveLength(0)
    await picture(page, '修正過時')
  })
}

test('離線更正重開仍是同一筆，放棄後以原編號結清', async ({ page, context }) => {
  const backend = await connect(context)
  await start(page, { token: 'a'.repeat(64) })
  backend.unavailable(true)
  await context.setOffline(true)
  await button(ledgerRow(page, 'manual'), '更正').click()
  await compact(page).getByRole('textbox', { name: '修正後金額' }).fill('0')
  await button(compact(page), '更正').click()
  await expect(compact(page)).toHaveCount(0)
  await expect.poll(async () => (await queue(page)).pending.length).toBe(1)
  const pending = (await queue(page)).pending[0]
  expect(pending).toMatchObject({ type: 'tx.correct', payload: { transaction_id: 'manual', expect_effective_amount: 14, new_amount: 0 } })
  await expect(ledgerRow(page, 'change')).toContainText('改成 +14')
  await page.keyboard.press('Escape')
  await openCard(page)
  await bankTab(page).click()
  expect((await queue(page)).pending[0].op_id).toBe(pending.op_id)
  await expect(ledgerRow(page, 'manual')).toContainText('待送')
  await page.evaluate(id => window.__pptTest.passport.cancel(id), pending.op_id)
  await page.clock.setFixedTime(new Date(Date.parse(NOW) + 30_000))
  await context.setOffline(false)
  await expect.poll(() => backend.cancelled, { timeout: 15_000 }).toContain(pending.op_id)
  await expect.poll(async () => (await queue(page)).pending).toEqual([])
  expect(backend.submitted.every(op => op.op_id === pending.op_id)).toBe(true)
  await expect(ledgerRow(page, 'change')).toContainText('改成 +14')
})

test('切班後晚到退扣分收據留在原班，送出沿用離線建立的編號', async ({ page, context }) => {
  const backend = await connect(context)
  await start(page, { token: 'a'.repeat(64) })
  backend.unavailable(true)
  await context.setOffline(true)
  await button(ledgerRow(page, 'direct'), '退回這筆').click()
  await expect(ledgerRow(page, 'direct')).toContainText('待送')
  const { op_id } = (await queue(page)).pending[0]
  await expect.poll(() => backend.submitted.map(op => op.op_id)).toContain(op_id)
  const sent = backend.submitted.length
  backend.hold()
  backend.unavailable(false)
  await page.clock.setFixedTime(new Date(Date.parse(NOW) + 30_000))
  await context.setOffline(false)
  await expect.poll(() => backend.submitted.slice(sent).map(op => op.op_id), { timeout: 15_000 }).toContain(op_id)
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), { ...DEMO_SCOPE, classId: 'other-scope' })
  await expect(passport(page)).toHaveCount(0)
  backend.release()
  expect((await queue(page)).pending).toEqual([])
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  await expect.poll(async () => (await queue(page)).pending).toEqual([])
  expect(backend.submitted.every(op => op.op_id === op_id)).toBe(true)
  await openCard(page)
  await bankTab(page).click()
  await expect(ledgerRow(page, 'direct')).toContainText('已退回')
})

const duplicateWarning = {
  code: 'POSSIBLE_DUPLICATE', student_id: FIRST, rule_id: 'club-plus',
  prior_op_id: 'previous-rule-operation', prior_actor_kind: 'agent', prior_at: '2026-11-15T00:56:15Z',
}

async function commitRule(page, context, warnings) {
  const backend = await connect(context, operation => operation.type === 'points.apply_rule' ? warnings : [])
  await start(page, { token: 'a'.repeat(64) })
  const quickRule = button(book(page), ruleName + ' +10')
  await quickRule.click()
  const notice = book(page).locator('.ppt-passbook-rule-notice[aria-live="polite"]')
  await expect(notice.getByText('已記：' + ruleName + ' +10', { exact: true })).toBeVisible()
  expect(backend.submitted).toMatchObject([{
    type: 'points.apply_rule', payload: { student_id: FIRST, rule_id: 'club-plus', rule_version: 1 },
  }])
  await expect(ledgerRow(page, 'entry-11')).toContainText(ruleName)
  return { notice, quickRule }
}

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬規則成立與小野重複提示同時顯示，可關掉', async ({ page, context }) => {
    await page.setViewportSize({ width, height })
    const { notice, quickRule } = await commitRule(page, context, [duplicateWarning])
    const message = notice.getByText('小野 3 分鐘前也記過這一條，可能重複', { exact: true })
    await expect(message).toBeVisible()
    await expect(quickRule).toBeEnabled()
    await notice.scrollIntoViewIfNeeded()
    await expect(message).toBeInViewport()
    await picture(page, '規則成立與重複提示')
    await button(notice, '關掉').click()
    await expect(notice).toBeEmpty()
    await expect(ledgerRow(page, 'entry-11')).toContainText(ruleName)
    await tab(page, '任務').click()
    await bankTab(page).click()
    await expect(notice).toBeEmpty()
  })
}

test('規則成立顯示另一位老師，不到一分鐘按一分鐘提示', async ({ page, context }) => {
  const warning = { ...duplicateWarning, prior_actor_kind: 'teacher', prior_at: '2026-11-15T00:59:30Z' }
  const { notice } = await commitRule(page, context, [warning])
  await expect(notice.getByText('另一位老師 1 分鐘前也記過這一條，可能重複', { exact: true })).toBeVisible()
})

for (const [name, warnings] of [
  ['自己已記，正式收據沒有警告', []],
  ['超過十分鐘', [{ ...duplicateWarning, prior_at: '2026-11-15T00:49:59Z' }]],
  ['其他學生或規則', [{ ...duplicateWarning, student_id: 'other-student' }, { ...duplicateWarning, rule_id: 'room-plus' }]],
]) {
  test('規則成立時不提示重複：' + name, async ({ page, context }) => {
    const { notice } = await commitRule(page, context, warnings)
    await expect(notice.getByText('可能重複', { exact: false })).toHaveCount(0)
  })
}

test('常駐說明：護照保留副標，存摺金額沒有提示字且仍可編輯', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  await enter(page)
  await loadPassbook(page)
  await openCard(page)
  const dialog = passport(page)
  await expect(dialog).toHaveAccessibleName('1號 測試01')
  await expect(dialog.getByText('村民護照', { exact: true })).toBeVisible()
  await picture(page, '村民護照開頭')
  await bankTab(page).click()
  const amount = book(page).getByRole('textbox', { name: '金額', exact: true })
  await expect(amount).toHaveAccessibleName('金額')
  await expect(amount).not.toHaveAttribute('placeholder')
  await amount.scrollIntoViewIfNeeded()
  await picture(page, '村民護照存摺手動調整')
  await amount.fill('-10')
  await expect(button(book(page), '送出')).toBeEnabled()
})

test('常駐說明：復原道具成功後保留結果及退貨入口，省略說明', async ({ page, context, baseURL }) => {
  const backend = await captureRequest(context, new URL(baseURL).origin)
  await page.setViewportSize({ width: 1180, height: 820 })
  await start(page, { token: 'a'.repeat(64) })
  await button(ledgerRow(page, 'buy'), '去背包').click()
  await button(usedItem(page), '復原使用').click()
  await expect(passport(page).getByText('已復原：' + wallet)).toBeVisible()
  await expect(button(ledgerRow(page, 'buy'), '退貨')).toBeEnabled()
  expect(backend.submitted).toHaveLength(1)
  await expect(passport(page).getByText('回到背包，購買那一筆可以退貨', { exact: true })).toHaveCount(0)
})
