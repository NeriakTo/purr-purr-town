import { expect, test } from '@playwright/test'

// 撤不了小框疊在別的視窗上（底下用測試視窗代替點收明細）、鍵盤與焦點、減少動態。
// 疊層、Esc 只關最上層、背景停用、焦點歸還都走共用視窗那一套，這裡驗小框也照那一套走。
const READY = '.ppt-app[data-app-status="ready"]'
const COMPACT = '[role="alertdialog"]'
const WINDOW = '[role="dialog"]'
const SYNC = '.ppt-work-topbar [data-sync-kind]'
// 測試視窗內容裡的第一顆按鈕是「測試按鈕一」（測試入口 shell 畫的，下面會核對字）。
const FIRST_TEST_BUTTON = '[role="dialog"] .ppt-dialog__body button'

// 八張依線框順序：[代號, 每條路的按鈕字]。
const CARDS = [
  ['status-changed', ['去改狀態', '去退扣分']],
  ['correction-changed', ['退回重訂', '取消再記一輪']],
  ['legacy-resolved', ['去改狀態']],
  ['open-round', ['看輪次', '不復原']],
  ['effect-active', ['去改狀態', '去退扣分']],
  ['tx-corrected', ['再更正一次', '不處理']],
  ['tx-reversed', ['另記調整', '不處理']],
  ['item-changed', ['去復原使用', '手動加回']],
]

async function openWorkPage(page, { width = 1180, height = 820 } = {}) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.nested))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
  await page.mouse.move(0, 0)
  return pageErrors
}

const settle = page => page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'))

async function openOverTestWindow(page) {
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(page.locator(WINDOW)).toHaveCount(1)
  expect(await page.evaluate(selector => document.querySelector(selector)?.textContent, FIRST_TEST_BUTTON)).toBe('測試按鈕一')
  await page.evaluate(selector => window.__pptTest.nested.openUndoBlocked('status-changed', { returnFocus: selector }), FIRST_TEST_BUTTON)
  await expect(page.locator(COMPACT)).toHaveCount(1)
  await settle(page)
}

for (const width of [1180, 390]) {
  test(`疊在測試視窗上（寬度 ${width}）：小框在最上層、底下的視窗停用；Esc 一次只關小框，焦點回到「測試按鈕一」，再 Esc 才關測試視窗；用「關掉」關也一樣`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height: 844 })
    const window_ = page.locator(WINDOW)
    const compact = page.locator(COMPACT)
    const first = window_.locator('button', { hasText: '測試按鈕一' })

    for (const how of ['Esc', '關掉']) {
      await openOverTestWindow(page)
      // 小框中心點點到的是小框裡的元素；底下測試視窗那一層加了 inert。
      const hit = await compact.evaluate(section => {
        const rect = section.getBoundingClientRect()
        return Boolean(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest('[role="alertdialog"]'))
      })
      expect(hit, how).toBe(true)
      expect(await window_.evaluate(section => section.closest('.ppt-dialog-backdrop').hasAttribute('inert'))).toBe(true)
      expect(await compact.evaluate(section => section.closest('.ppt-dialog-backdrop').hasAttribute('inert'))).toBe(false)

      // 按底下視窗的按鈕沒有反應：程式派發的點擊被攔下（開第二層沒開出來），滑鼠點到的是小框的遮罩。
      await window_.locator('button', { hasText: '開第二層' }).dispatchEvent('click')
      const second = await window_.locator('button', { hasText: '測試按鈕二' }).evaluate(button => {
        const rect = button.getBoundingClientRect()
        return [rect.left + rect.width / 2, rect.top + rect.height / 2]
      })
      await page.mouse.click(...second)
      await page.waitForTimeout(100)
      await expect(window_).toHaveCount(1)
      await expect(compact).toHaveCount(1)
      expect(await page.evaluate(() => window.__pptTest.nested.pressedPaths())).toEqual([])

      if (how === 'Esc') await page.keyboard.press('Escape')
      else await compact.getByRole('button', { name: '關掉' }).click()
      await expect(compact).toHaveCount(0)
      await expect(window_).toHaveCount(1)
      await expect(first).toBeFocused()

      await page.keyboard.press('Escape')
      await expect(window_).toHaveCount(0)
    }
    expect(pageErrors).toEqual([])
  })
}

const focusState = page => page.evaluate(() => {
  const active = document.activeElement
  const style = getComputedStyle(active)
  return {
    label: active.getAttribute('role') === 'alertdialog' ? '小框本身' : active.textContent,
    inside: Boolean(active.closest('[role="alertdialog"]')),
    focusVisible: active.matches(':focus-visible'),
    outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
  }
})

test('鍵盤與焦點（1180）：開啟時焦點在小框本身；Tab 依序走過每條路的按鈕與「關掉」再繞回第一顆，Shift+Tab 反過來；焦點不跑出小框，都是全站焦點框', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const ring = await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.style.cssText = 'outline-style: solid; outline-width: var(--ppt-focus-width); outline-color: var(--ppt-focus-outer)'
    document.body.append(probe)
    const style = getComputedStyle(probe)
    const value = `solid ${style.outlineWidth} ${style.outlineColor}`
    probe.remove()
    return value
  })
  for (const [card, buttons] of CARDS) {
    await page.evaluate(([key, selector]) => window.__pptTest.nested.openUndoBlocked(key, { returnFocus: selector }), [card, SYNC])
    await expect(page.locator(COMPACT)).toHaveCount(1)
    expect((await focusState(page)).label, card).toBe('小框本身')

    const order = [...buttons, '關掉']
    for (const expected of [...order, order[0]]) {
      await page.keyboard.press('Tab')
      const state = await focusState(page)
      expect(state, `${card} Tab`).toEqual({ label: expected, inside: true, focusVisible: true, outline: ring })
    }
    // 這時焦點在第一顆，Shift+Tab 先繞到「關掉」，再一路往前，最後再繞回「關掉」。
    const backwards = [...order].reverse()
    for (const expected of [...backwards, backwards[0]]) {
      await page.keyboard.press('Shift+Tab')
      const state = await focusState(page)
      expect(state, `${card} Shift+Tab`).toEqual({ label: expected, inside: true, focusVisible: true, outline: ring })
    }
    await page.keyboard.press('Escape')
    await expect(page.locator(COMPACT)).toHaveCount(0)
    await expect(page.locator(SYNC)).toBeFocused()
  }

  // 剛開啟時（焦點在小框本身）按 Shift+Tab，落在最後一顆「關掉」。
  await page.evaluate(() => window.__pptTest.nested.openUndoBlocked('tx-reversed'))
  await expect(page.locator(COMPACT)).toHaveCount(1)
  await page.keyboard.press('Shift+Tab')
  expect((await focusState(page)).label).toBe('關掉')
  expect(pageErrors).toEqual([])
})

// 小框、它的遮罩與裡面每個元素的動畫與轉場時間。
const motionDurations = page => page.locator(COMPACT).evaluate(section => {
  const seconds = value => value.split(',').map(part => parseFloat(part) || 0)
  const values = []
  for (const element of [section.closest('.ppt-dialog-backdrop'), section, ...section.querySelectorAll('*')]) {
    const style = getComputedStyle(element)
    values.push(...seconds(style.animationDuration), ...seconds(style.transitionDuration))
  }
  return values
})

test('減少動態：平常小框與遮罩有共用視窗的開場動畫；開了減少動態時，小框、遮罩與裡面的按鈕動畫與轉場時間都是 0', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  await page.evaluate(() => window.__pptTest.nested.openUndoBlocked('status-changed'))
  await expect(page.locator(COMPACT)).toHaveCount(1)
  // 對照組：平常有動畫或轉場，避免下面的檢查空過。
  expect((await motionDurations(page)).some(value => value > 0)).toBe(true)
  await page.keyboard.press('Escape')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [card] of CARDS) {
    await page.evaluate(key => window.__pptTest.nested.openUndoBlocked(key), card)
    await expect(page.locator(COMPACT)).toHaveCount(1)
    const durations = await motionDurations(page)
    expect(durations.length).toBeGreaterThan(0)
    expect(durations.filter(value => value > 0), card).toEqual([])
    await page.keyboard.press('Escape')
  }
  await page.evaluate(() => window.__pptTest.nested.openSample())
  expect((await motionDurations(page)).filter(value => value > 0)).toEqual([])
  expect(pageErrors).toEqual([])
})
