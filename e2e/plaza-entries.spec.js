import { expect, test } from '@playwright/test'

// 村民廣場的標題列、三個入口與鍵盤焦點：
// 標題列左邊立體小圖加「村民廣場」、右邊六格；卡片、「待確認」、「新增村民」各開一個只有標題的共用視窗，
// 關閉後焦點回到按的那一個、不產生待送；可點元件用全站焦點框，卡片拿到焦點時窄條與硬底陰影照留。
const READY = '.ppt-app[data-app-status="ready"]'
const PRESSES = ['滑鼠', 'Enter', '空白鍵']

async function openWorkPage(page, width = 1180, height = 900) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.plaza))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
  await page.mouse.move(0, 0)
  return pageErrors
}

function resolveVars(page, pairs) {
  return page.evaluate(entries => {
    const probe = document.createElement('div')
    document.body.append(probe)
    const out = {}
    for (const [property, value] of entries) {
      probe.style.cssText = `border-style: solid; border-width: 1px; outline-style: solid; ${property}: ${value}`
      out[`${property}|${value}`] = getComputedStyle(probe).getPropertyValue(property)
    }
    probe.remove()
    return out
  }, pairs)
}

const TILES = [
  ['allDone', '都完成', 'ok', 'solid'], ['hasLate', '有遲交', 'late', 'solid'], ['incomplete', '未完成', 'miss', 'solid'],
  ['allLeave', '整天請假', 'leave', 'solid'], ['pending', '待收', 'pend', 'dashed'], ['toConfirm', '待確認', 'prop', 'solid'],
]
const tileColors = tone => tone === 'pend'
  ? { 'background-color': 'var(--ppt-card)', 'border-top-color': 'var(--ppt-pend-line)', color: 'var(--ppt-pend-fg)' }
  : { 'background-color': `var(--ppt-${tone}-bg)`, 'border-top-color': `var(--ppt-${tone}-fg)`, color: `var(--ppt-${tone}-fg)` }

for (const width of [1440, 1180, 1024, 820, 390]) {
  test(`標題列（寬度 ${width}）：左邊 20×20 立體小圖加「村民廣場」，右邊六格依序；顏色是指定變數；只有「待確認」是按鈕、不小於 44 見方`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, width)
    const heading = page.locator('.ppt-plaza__heading')
    await expect(heading).toHaveText('村民廣場')
    expect(await heading.locator('.ppt-icon').evaluate(element => element.getBoundingClientRect().toJSON())).toMatchObject({ width: 20, height: 20 })
    const tiles = await page.locator('.ppt-plaza-counts > *').evaluateAll(elements => elements.map(element => {
      const style = getComputedStyle(element)
      return {
        key: element.dataset.pptCount, tag: element.tagName, label: element.querySelector('.ppt-plaza-tile__label').textContent,
        tabIndex: element.tabIndex, rect: element.getBoundingClientRect().toJSON(),
        style: { 'background-color': style.backgroundColor, 'border-top-color': style.borderTopColor, color: style.color, 'border-top-style': style.borderTopStyle },
      }
    }))
    expect(tiles.map(tile => [tile.key, tile.label])).toEqual(TILES.map(([key, label]) => [key, label]))
    for (const [index, [, , tone, borderStyle]] of TILES.entries()) {
      const want = tileColors(tone)
      const resolved = await resolveVars(page, Object.entries(want))
      for (const [property, value] of Object.entries(want)) expect(tiles[index].style[property], `${tone} 的 ${property}`).toBe(resolved[`${property}|${value}`])
      expect(tiles[index].style['border-top-style']).toBe(borderStyle)
    }
    for (const tile of tiles.slice(0, 5)) {
      expect(tile.tag).toBe('SPAN')
      expect(tile.tabIndex).toBeLessThan(0)
    }
    const confirm = tiles[5]
    expect(confirm.tag).toBe('BUTTON')
    expect(confirm.rect.width).toBeGreaterThanOrEqual(44)
    expect(confirm.rect.height).toBeGreaterThanOrEqual(44)

    const title = await page.locator('.ppt-plaza__title').evaluate(element => element.getBoundingClientRect().toJSON())
    if (width >= 1180) {
      expect(title.height).toBeCloseTo(44, 1)
      const headingBox = await heading.evaluate(element => element.getBoundingClientRect().toJSON())
      for (const tile of tiles) {
        expect(tile.rect.y, '六格和名稱同一列').toBeGreaterThanOrEqual(title.y)
        expect(tile.rect.bottom).toBeLessThanOrEqual(title.bottom)
        expect(tile.rect.x).toBeGreaterThan(headingBox.right)
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
    expect(pageErrors).toEqual([])
  })
}

async function press(page, locator, how) {
  if (how === '滑鼠') return locator.click()
  await locator.focus()
  return page.keyboard.press(how === 'Enter' ? 'Enter' : 'Space')
}

const ENTRIES = [
  { name: '村民卡', locator: page => page.locator('.ppt-plaza-card').first(), title: '1號 測試01', size: 'l' },
  { name: '待確認', locator: page => page.locator('button.ppt-plaza-tile--prop'), title: '待確認', size: 'm' },
  { name: '新增村民', locator: page => page.locator('.ppt-plaza-add'), title: '新增村民', size: 'm' },
]

test('三個入口：卡片、「待確認」、「新增村民」用滑鼠、Enter、空白鍵各按一次，開出護照或共用視窗；頁面仍是工作畫面；關閉後焦點回到按的那一個；沒有產生待送', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const sync = page.locator('.ppt-work-topbar [data-sync-kind]')
  const syncBefore = await sync.evaluateAll(markers => markers.map(marker => [marker.dataset.syncKind, marker.textContent]))
  const dialog = page.locator('[role="dialog"]')
  for (const entry of ENTRIES) {
    for (const how of PRESSES) {
      const opener = entry.locator(page)
      await press(page, opener, how)
      await expect(dialog, `${entry.name}／${how}`).toHaveCount(1)
      await expect(dialog.locator('.ppt-dialog__title')).toHaveText(entry.title)
      await expect(dialog).toHaveClass(new RegExp(`ppt-dialog--${entry.size}\\b`))
      if (entry.name === '村民卡') {
        await expect(dialog.getByRole('tab', { name: '任務' })).toBeVisible()
        await expect(dialog.getByRole('tab', { name: '編輯資料' })).toBeVisible()
      } else if (entry.name === '待確認') {
        await expect(dialog.getByRole('tab', { name: '學生點收 0' })).toBeVisible()
        await expect(dialog.getByText('目前沒有待確認的學生提議')).toBeVisible()
      } else {
        expect(await dialog.locator('.ppt-dialog__body').count(), '視窗只有標題與關閉鈕').toBe(0)
      }
      await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(opener, `${entry.name}／${how} 關閉後焦點`).toBeFocused()
    }
  }
  expect(await sync.evaluateAll(markers => markers.map(marker => [marker.dataset.syncKind, marker.textContent]))).toEqual(syncBefore)
  expect(pageErrors).toEqual([])
})

// 用 Tab 一路往下，直到焦點落在符合的元件上（鍵盤拿到焦點才會出現焦點框）。
async function tabTo(page, selector) {
  for (let count = 0; count < 120; count++) {
    await page.keyboard.press('Tab')
    if (await page.evaluate(target => document.activeElement?.matches(target) ?? false, selector)) return
  }
  throw new Error(`Tab 不到 ${selector}`)
}

const focusStyle = locator => locator.evaluate(element => {
  const style = getComputedStyle(element)
  return { outlineColor: style.outlineColor, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, shadow: style.boxShadow, visible: element.matches(':focus-visible') }
})

test('焦點：卡片、「待確認」、收合列、「新增村民」用 Tab 拿到焦點時是全站焦點框；卡片拿到焦點時陰影仍含小隊旗色窄條與硬底陰影', async ({ page }) => {
  await openWorkPage(page)
  const want = await resolveVars(page, [
    ['outline-color', 'var(--ppt-focus-outer)'], ['outline-width', 'var(--ppt-focus-width)'],
    ['box-shadow', '0 0 0 var(--ppt-focus-offset) var(--ppt-focus-inner), inset 4px 0 0 var(--ppt-flag-a), var(--ppt-v4-sh-card)'],
    ['box-shadow', '0 0 0 var(--ppt-focus-offset) var(--ppt-focus-inner), var(--ppt-v4-sh-btn)'],
    ['box-shadow', '0 0 0 var(--ppt-focus-offset) var(--ppt-focus-inner)'],
  ])
  const ring = { outlineColor: want['outline-color|var(--ppt-focus-outer)'], outlineStyle: 'solid', outlineWidth: want['outline-width|var(--ppt-focus-width)'], visible: true }
  await page.locator('body').click({ position: { x: 1, y: 1 } })
  await tabTo(page, 'button.ppt-plaza-tile--prop')
  expect(await focusStyle(page.locator('button.ppt-plaza-tile--prop'))).toEqual({ ...ring, shadow: want['box-shadow|0 0 0 var(--ppt-focus-offset) var(--ppt-focus-inner)'] })
  await page.keyboard.press('Tab')
  const card = page.locator('.ppt-plaza-card').first()
  await expect(card).toBeFocused()
  expect(await focusStyle(card)).toEqual({ ...ring, shadow: want['box-shadow|0 0 0 var(--ppt-focus-offset) var(--ppt-focus-inner), inset 4px 0 0 var(--ppt-flag-a), var(--ppt-v4-sh-card)'] })
  await tabTo(page, '.ppt-plaza-add')
  expect(await focusStyle(page.locator('.ppt-plaza-add'))).toEqual({ ...ring, shadow: want['box-shadow|0 0 0 var(--ppt-focus-offset) var(--ppt-focus-inner)'] })
  await page.keyboard.press('Tab')
  const fold = page.locator('.ppt-plaza-fold').first()
  await expect(fold).toBeFocused()
  expect(await focusStyle(fold)).toEqual({ ...ring, shadow: want['box-shadow|0 0 0 var(--ppt-focus-offset) var(--ppt-focus-inner), var(--ppt-v4-sh-btn)'] })
})
