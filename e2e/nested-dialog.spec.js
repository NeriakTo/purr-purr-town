import { expect, test } from '@playwright/test'

// 巢狀確認小框（測試入口的測試樣本）：結構與一般視窗分開、按鈕列靠右、寬度、高度跟內容、
// 主要按鈕的啟用與停用外觀、content 裡的 close 只關這一個、Esc 關掉後焦點回到 returnFocus。
const READY = '.ppt-app[data-app-status="ready"]'
const COMPACT = '[role="alertdialog"]'
const MAP_BUTTON = '.ppt-work-topbar__map'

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

// 開場動畫與滑過的轉場跑完才量位置與顏色。
const settle = page => page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'))

async function openSample(page, options = {}) {
  await page.evaluate(value => window.__pptTest.nested.openSample(value), options)
  await expect(page.locator(COMPACT)).toHaveCount(1)
  await settle(page)
  return page.locator(COMPACT)
}

function resolveVars(page, pairs) {
  return page.evaluate(entries => {
    const probe = document.createElement('div')
    document.body.append(probe)
    const out = {}
    for (const [property, value] of entries) {
      probe.style.cssText = `border-style: solid; border-width: 1px; ${property}: ${value}`
      out[`${property}|${value}`] = getComputedStyle(probe).getPropertyValue(property)
    }
    probe.remove()
    return out
  }, pairs)
}

const buttonLook = locator => locator.evaluate(element => {
  const style = getComputedStyle(element)
  return {
    background: style.backgroundColor, border: style.borderTopColor, borderStyle: style.borderTopStyle,
    color: style.color, weight: style.fontWeight,
  }
})

test('小框的結構：role alertdialog、aria-modal、aria-labelledby 指到最上面的 h2、類別與 data-ppt-dialog；沒有關閉鈕與頂端標題列。一般視窗照舊', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  const window_ = page.locator('[role="dialog"]')
  await expect(window_).toHaveCount(1)
  await expect(window_).toHaveClass('ppt-dialog ppt-dialog--m')
  await expect(window_.locator('header.ppt-dialog__header > h2')).toHaveText('測試視窗')
  await expect(window_.getByRole('button', { name: '關閉' })).toHaveCount(1)

  const compact = await openSample(page)
  const shape = await compact.evaluate(section => ({
    modal: section.getAttribute('aria-modal'),
    labelledBy: section.getAttribute('aria-labelledby'),
    firstChild: `${section.firstElementChild.tagName}#${section.firstElementChild.id}`,
    className: section.className,
    dialogId: section.dataset.pptDialog,
    headers: section.querySelectorAll('header').length,
  }))
  expect(shape).toEqual({
    modal: 'true', labelledBy: shape.labelledBy, firstChild: `H2#${shape.labelledBy}`,
    className: 'ppt-dialog ppt-dialog--compact', dialogId: shape.dialogId, headers: 0,
  })
  expect(shape.dialogId).toMatch(/^ppt-dialog-\d+$/)
  await expect(compact).toHaveAccessibleName('測試小框')
  await expect(compact.getByRole('button', { name: '關閉' })).toHaveCount(0)
  // 小框是 alertdialog，不算進一般視窗的數量。
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  expect(pageErrors).toEqual([])
})

for (const [width, expected] of [[1180, 384], [390, 358]]) {
  test(`測試小框（寬度 ${width}）：標題、內文、底部兩顆鈕；按鈕列靠右、鈕距 8、上距 14；寬 ${expected}；高度跟內容`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height: 844 })
    const compact = await openSample(page)
    await expect(compact.locator('h2')).toHaveText('測試小框')
    await expect(compact.locator('p')).toHaveText('測試內文')
    await expect(compact.getByRole('button')).toHaveText(['測試取消', '測試確定'])

    const box = await compact.evaluate(section => {
      const rect = element => element.getBoundingClientRect()
      const style = getComputedStyle(section)
      const [cancel, confirm] = section.querySelectorAll('button')
      const text = section.querySelector('p')
      const inner = rect(section).right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
      return {
        width: rect(section).width,
        height: rect(section).height,
        contentHeight: rect(confirm).bottom - rect(section.querySelector('h2')).top,
        chrome: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth),
        scrolls: section.scrollHeight > section.clientHeight,
        rightGap: inner - rect(confirm).right,
        buttonGap: rect(confirm).left - rect(cancel).right,
        topGap: rect(cancel).top - rect(text).bottom,
        sameRow: rect(cancel).top === rect(confirm).top,
      }
    })
    expect(Math.abs(box.width - expected), `寬 ${box.width}`).toBeLessThanOrEqual(1)
    expect(Math.abs(box.height - box.contentHeight - box.chrome), `高 ${box.height}`).toBeLessThanOrEqual(1)
    expect(box.scrolls).toBe(false)
    expect(Math.abs(box.rightGap), '靠右').toBeLessThanOrEqual(1)
    expect(Math.abs(box.buttonGap - 8), `鈕距 ${box.buttonGap}`).toBeLessThanOrEqual(1)
    expect(Math.abs(box.topGap - 14), `上距 ${box.topGap}`).toBeLessThanOrEqual(1)
    expect(box.sameRow).toBe(true)
    expect(pageErrors).toEqual([])
  })
}

test('「測試確定」停用時按了沒反應、外觀是 .ppt-button 停用的樣子；啟用時是主要按鈕（海洋藍底與框、白字、粗體），滑過換深藍', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const vars = await resolveVars(page, [
    ['background-color', 'var(--ppt-ocean)'], ['background-color', 'var(--ppt-button-primary-hover)'], ['color', 'var(--ppt-on-ocean)'],
    ['border-top-color', 'var(--ppt-button-primary-edge)'],
    ['background-color', 'var(--ppt-button-disabled-face)'], ['border-top-color', 'var(--ppt-button-disabled-edge)'], ['color', 'var(--ppt-button-disabled-ink)'],
    ['background-color', 'var(--ppt-card)'], ['border-top-color', 'var(--ppt-button-edge)'], ['color', 'var(--ppt-button-ink)'],
  ])
  const disabledLook = {
    background: vars['background-color|var(--ppt-button-disabled-face)'], border: vars['border-top-color|var(--ppt-button-disabled-edge)'],
    borderStyle: 'dashed', color: vars['color|var(--ppt-button-disabled-ink)'], weight: '400',
  }

  let compact = await openSample(page, { primaryDisabled: true })
  const confirm = compact.getByRole('button', { name: '測試確定' })
  await expect(confirm).toBeDisabled()
  expect(await buttonLook(confirm)).toEqual(disabledLook)
  const center = await confirm.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return [rect.left + rect.width / 2, rect.top + rect.height / 2]
  })
  await page.mouse.click(...center)
  await confirm.hover()
  await settle(page)
  expect(await buttonLook(confirm), '停用時滑過也不變').toEqual(disabledLook)
  await expect(compact).toHaveCount(1)
  expect(await page.evaluate(() => window.__pptTest.nested.pressedPaths())).toEqual([])
  // 一般按鈕照 .ppt-button 平常的樣子。
  await page.mouse.move(0, 0)
  await settle(page)
  expect(await buttonLook(compact.getByRole('button', { name: '測試取消' }))).toEqual({
    background: vars['background-color|var(--ppt-card)'], border: vars['border-top-color|var(--ppt-button-edge)'],
    borderStyle: 'solid', color: vars['color|var(--ppt-button-ink)'], weight: '400',
  })
  await page.keyboard.press('Escape')
  await expect(compact).toHaveCount(0)

  compact = await openSample(page)
  const enabled = compact.getByRole('button', { name: '測試確定' })
  await expect(enabled).toBeEnabled()
  expect(await buttonLook(enabled)).toEqual({
    background: vars['background-color|var(--ppt-ocean)'], border: vars['border-top-color|var(--ppt-button-primary-edge)'],
    borderStyle: 'solid', color: vars['color|var(--ppt-on-ocean)'], weight: '700',
  })
  await enabled.hover()
  await settle(page)
  expect(await buttonLook(enabled)).toMatchObject({
    background: vars['background-color|var(--ppt-button-primary-hover)'], border: vars['border-top-color|var(--ppt-button-primary-edge)'],
    color: vars['color|var(--ppt-on-ocean)'], weight: '700',
  })
  await enabled.click()
  await expect(compact).toHaveCount(0)
  expect(await page.evaluate(() => window.__pptTest.nested.pressedPaths())).toEqual(['sample-confirm'])
  expect(pageErrors).toEqual([])
})

test('content 裡的 close 只關這一個小框：疊在測試視窗上按「測試取消」，測試視窗還在、焦點回到開它的按鈕', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  const window_ = page.locator('[role="dialog"]')
  const opener = window_.locator('button', { hasText: '測試按鈕二' })
  await opener.focus()
  const compact = await openSample(page)
  await compact.getByRole('button', { name: '測試取消' }).click()
  await expect(compact).toHaveCount(0)
  await expect(window_).toHaveCount(1)
  await expect(opener).toBeFocused()
  expect(await page.evaluate(() => window.__pptTest.nested.pressedPaths())).toEqual([])
  expect(pageErrors).toEqual([])
})

test('Esc 關掉小框後焦點回到 returnFocus（頁首同步指示）', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const compact = await openSample(page, { returnFocus: MAP_BUTTON })
  expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('alertdialog')
  await page.keyboard.press('Escape')
  await expect(compact).toHaveCount(0)
  await expect(page.locator(MAP_BUTTON)).toBeFocused()
  expect(pageErrors).toEqual([])
})
