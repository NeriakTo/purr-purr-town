import { expect, test } from '@playwright/test'

// 共用視窗：疊兩層、Esc 只關最上層、焦點歸還、視窗開著時頁面不捲動。
const READY = '.ppt-app[data-app-status="ready"]'

async function openEntry(page) {
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.shell))
  return pageErrors
}

test('疊兩層：Esc 只關第二層、焦點回到第一層裡開啟它的按鈕，再按一次才關第一層', async ({ page }) => {
  const pageErrors = await openEntry(page)
  const dialogs = page.locator('[role="dialog"]')
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(dialogs).toHaveCount(1)

  const opener = dialogs.first().getByRole('button', { name: '開第二層' })
  await opener.click()
  await expect(dialogs).toHaveCount(2)
  await expect(dialogs.last()).toContainText('測試第二層')
  expect(await page.evaluate(() => document.activeElement.closest('[role="dialog"]')?.textContent ?? ''))
    .toContain('測試第二層')

  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(1)
  await expect(dialogs.first()).toContainText('測試視窗')
  await expect(opener).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('視窗開著時頁面不捲動，關掉之後恢復', async ({ page }) => {
  await openEntry(page)
  const overflow = () => page.evaluate(() => getComputedStyle(document.body).overflow)
  const before = await overflow()
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  expect(await overflow()).toBe('hidden')
  await page.keyboard.press('Escape')
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  expect(await overflow()).toBe(before)
})

test('關閉鈕不小於 44 見方，視窗裡的字不小於 12 像素', async ({ page }) => {
  await openEntry(page)
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  const close = page.locator('[role="dialog"]').getByRole('button', { name: '關閉' })
  const box = await close.boundingBox()
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  const title = page.locator('[role="dialog"] h2')
  expect(parseFloat(await title.evaluate(element => getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(12)
})

async function enterDemoClass(page) {
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('[data-sync-kind]')).toHaveCount(1)
}

function focusInDialog(page) {
  return page.evaluate(() => {
    const active = document.activeElement
    const label = active ? `${active.tagName}:${active.getAttribute('aria-label') ?? ''}:${active.textContent.trim().slice(0, 12)}` : ''
    return { inside: Boolean(active?.closest('[role="dialog"]')), label }
  })
}

for (const width of [1180, 390]) {
  test(`共用視窗（寬度 ${width}）：產品入口開「連線與待送」，Esc 與關閉鈕關掉後焦點都回到同步指示`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const pageErrors = await openEntry(page)
    await enterDemoClass(page)
    const indicator = page.locator('[data-sync-kind]')
    const dialogs = page.locator('[role="dialog"]')

    await indicator.click()
    await expect(dialogs).toHaveCount(1)
    await expect(dialogs.locator('h2')).toHaveText('連線與待送')
    expect((await focusInDialog(page)).inside).toBe(true)
    await page.keyboard.press('Escape')
    await expect(dialogs).toHaveCount(0)
    await expect(indicator).toBeFocused()

    await indicator.click()
    await expect(dialogs).toHaveCount(1)
    await dialogs.getByRole('button', { name: '關閉' }).click()
    await expect(dialogs).toHaveCount(0)
    await expect(indicator).toBeFocused()
    expect(pageErrors).toEqual([])
  })

  test(`共用視窗（寬度 ${width}）：測試視窗裡 Tab 與 Shift+Tab 只在視窗內循環，背景停用，關閉後焦點回到同步指示`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await openEntry(page)
    await enterDemoClass(page)
    const indicator = page.locator('[data-sync-kind]')
    const dialogs = page.locator('[role="dialog"]')
    await indicator.focus()
    await expect(indicator).toBeFocused()
    await page.evaluate(() => window.__pptTest.shell.openTestDialog())
    await expect(dialogs).toHaveCount(1)
    expect((await focusInDialog(page)).inside).toBe(true)

    for (const key of ['Tab', 'Shift+Tab']) {
      const seen = new Set()
      for (let press = 1; press <= 12; press++) {
        await page.keyboard.press(key)
        const focus = await focusInDialog(page)
        expect(focus.inside, `${key} 第 ${press} 次落在 ${focus.label}`).toBe(true)
        seen.add(focus.label)
      }
      expect(seen.size, `${key} 走過的控制項`).toBeGreaterThanOrEqual(3)
    }

    await indicator.evaluate(element => element.focus())
    expect((await focusInDialog(page)).inside).toBe(true)
    await indicator.dispatchEvent('click')
    await page.waitForTimeout(100)
    await expect(dialogs).toHaveCount(1)

    await page.keyboard.press('Escape')
    await expect(dialogs).toHaveCount(0)
    await expect(indicator).toBeFocused()
  })
}

const FUNCTION_CODES = [
  ['tasks', '任務總覽'], ['history', '村莊歷史'], ['shop', '橘喵商店'], ['wealth', '財富榜'], ['tools', '課堂法寶'],
  ['seating', '座位表'], ['squads', '小隊管理'], ['comments', '評語助手'], ['settings', '村莊設定'],
]

test('九個功能代號各開一次：視窗標題等於功能名稱，關閉後焦點回到原入口', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await enterDemoClass(page)
  const indicator = page.locator('[data-sync-kind]')
  const dialogs = page.locator('[role="dialog"]')
  for (const [index, [code, name]] of FUNCTION_CODES.entries()) {
    await indicator.focus()
    await page.evaluate(value => window.__pptTest.shell.openFunction(value), code)
    await expect(dialogs).toHaveCount(1)
    await expect(dialogs.locator('h2')).toHaveText(name)
    if (index % 2 === 0) await page.keyboard.press('Escape')
    else await dialogs.getByRole('button', { name: '關閉' }).click()
    await expect(dialogs).toHaveCount(0)
    await expect(indicator, name).toBeFocused()
  }
  expect(pageErrors).toEqual([])
})

test('「進入小鎮」切到工作畫面，「返回列表」離開目前班級', async ({ page }) => {
  await openEntry(page)
  await enterDemoClass(page)
  await page.evaluate(() => window.__pptTest.shell.openFunction('enter-town'))
  await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
  await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
  await expect(page.locator('[data-page]')).toHaveCount(0)
  await expect(page.locator('[data-sync-kind]')).toHaveCount(0)
})

const TEST_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="teal"/></svg>'

test('共用小圖示：圖片被攔下時格子寬高不變、沒有破圖、旁邊的文字還在', async ({ page }) => {
  await page.route('**/test-icon-*.svg', route => (route.request().url().includes('blocked')
    ? route.abort()
    : route.fulfill({ contentType: 'image/svg+xml', body: TEST_ICON })))
  await openEntry(page)
  const dialogs = page.locator('[role="dialog"]')
  const cell = dialogs.locator('.ppt-icon')

  // 對照組：圖載得到時看得到圖，格子 24 見方。
  await page.evaluate(() => window.__pptTest.shell.openTestDialog({ iconSrc: '/test-icon-ok.svg' }))
  await expect(cell.locator('img')).toBeVisible()
  await expect.poll(() => cell.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0)
  const loaded = await cell.boundingBox()
  expect([loaded.width, loaded.height]).toEqual([24, 24])
  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)

  await page.evaluate(() => window.__pptTest.shell.openTestDialog({ iconSrc: '/test-icon-blocked.svg' }))
  await expect(dialogs).toHaveCount(1)
  await expect(cell.locator('img')).toHaveCount(0)
  const blocked = await cell.boundingBox()
  expect([blocked.width, blocked.height]).toEqual([loaded.width, loaded.height])
  await expect(dialogs.getByText('測試圖示文字')).toBeVisible()
  const brokenImages = await page.evaluate(() => [...document.images]
    .filter(image => image.complete && image.naturalWidth === 0 && image.getClientRects().length > 0).length)
  expect(brokenImages).toBe(0)
})

// 關閉後焦點回不去開啟它的元件時的去處：下面還有一層就放到那一層的視窗本身；
// 沒有下一層就放到頁面區目前那一頁，那一頁也不在時放到頁面區本身。不放到頁首指示或橫幅按鈕。
const PAGE_MOUNT = 'section.ppt-page'
const PAGE_AREA = 'main.ppt-pages'

async function closeWith(page, dialog, how) {
  if (how === 'Esc') await page.keyboard.press('Escape')
  else await dialog.getByRole('button', { name: '關閉' }).click()
}

for (const how of ['Esc', '關閉鈕']) {
  test(`開啟鈕在視窗開著時卸載（橫幅從「需要處理」換成「登入已到期」），按${how}關閉後焦點落到頁面區目前那一頁`, async ({ page }) => {
    const pageErrors = await openEntry(page)
    await enterDemoClass(page)
    const dialogs = page.locator('[role="dialog"]')
    await page.evaluate(() => window.__pptTest.demoClass.createNeedsAttention(1))
    await expect(page.locator('[data-banner]')).toHaveAttribute('data-banner', 'issue')
    // 視窗開著時背景加了 inert，按角色找不到背景的按鈕，所以背景一律用 CSS 選擇器找。
    const view = page.locator('[data-banner] button', { hasText: '查看' })
    await view.click()
    await expect(dialogs).toHaveCount(1)
    await expect(dialogs.locator('h2')).toHaveText('連線與待送')

    await page.evaluate(() => window.__pptTest.demoClass.expireLogin())
    await expect(page.locator('[data-banner="login"]')).toHaveCount(1)
    await expect(view).toHaveCount(0)

    await closeWith(page, dialogs, how)
    await expect(dialogs).toHaveCount(0)
    await expect(page.locator(PAGE_MOUNT)).toBeFocused()
    expect(pageErrors).toEqual([])
  })

  test(`疊兩層：第一層裡的開啟鈕在第二層開著時消失，按${how}關第二層後焦點落到第一層視窗本身`, async ({ page }) => {
    const pageErrors = await openEntry(page)
    const dialogs = page.locator('[role="dialog"]')
    await page.evaluate(() => window.__pptTest.shell.openTestDialog())
    await dialogs.first().getByRole('button', { name: '開第二層' }).click()
    await expect(dialogs).toHaveCount(2)
    await dialogs.first().locator('button', { hasText: '開第二層' }).evaluate(button => button.remove())

    await closeWith(page, dialogs.last(), how)
    await expect(dialogs).toHaveCount(1)
    await expect(dialogs.first()).toContainText('測試視窗')
    await expect(dialogs.first()).toBeFocused()
    expect(pageErrors).toEqual([])
  })
}

test('開啟鈕還在但已經拿不到焦點（被停用），關閉後焦點落到頁面區目前那一頁', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await enterDemoClass(page)
  const indicator = page.locator('[data-sync-kind]')
  const dialogs = page.locator('[role="dialog"]')
  await indicator.focus()
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(dialogs).toHaveCount(1)
  await indicator.evaluate(button => { button.disabled = true })

  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)
  await expect(page.locator(PAGE_MOUNT)).toBeFocused()
  expect(pageErrors).toEqual([])
})

test('開啟鈕與頁面區目前那一頁都不在了（視窗開著時離開班級），關閉後焦點落到頁面區本身', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await enterDemoClass(page)
  const indicator = page.locator('[data-sync-kind]')
  const dialogs = page.locator('[role="dialog"]')
  await indicator.focus()
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(dialogs).toHaveCount(1)
  await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
  await expect(indicator).toHaveCount(0)
  await expect(page.locator(PAGE_MOUNT)).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)
  await expect(page.locator(PAGE_AREA)).toBeFocused()
  expect(pageErrors).toEqual([])
})

// 只有標題與關閉鈕的功能視窗裡，在關閉鈕後面接上一個中間元件與「確認」鈕（都是測試自己放的，不歸 React 管）：
// input 是一般輸入框；fieldset 是 fieldset 包住的輸入框；refuse 是呼叫 focus() 也拿不到焦點的按鈕。
async function openWithConfirm(page, middleKind) {
  const dialog = page.locator('[role="dialog"]')
  await page.evaluate(() => window.__pptTest.shell.openFunction('tasks'))
  await expect(dialog).toHaveCount(1)
  await dialog.evaluate((panel, kind) => {
    const make = (tag, props = {}) => Object.assign(document.createElement(tag), props)
    const input = make('input', { type: 'text', name: 'middle' })
    input.setAttribute('aria-label', '中間的輸入框')
    let middle = input
    if (kind === 'fieldset') {
      middle = make('fieldset')
      middle.append(input)
    } else if (kind === 'refuse') {
      middle = make('button', { type: 'button', textContent: '拿不到焦點' })
      middle.focus = () => {}
    }
    panel.append(middle, make('button', { type: 'button', textContent: '確認' }))
  }, middleKind)
  return {
    dialog,
    close: dialog.getByRole('button', { name: '關閉' }),
    middle: dialog.locator('input[name="middle"]'),
    confirm: dialog.locator('button', { hasText: '確認' }),
  }
}

// 正向 Tab 從關閉走到確認、反向 Shift+Tab 從確認走到關閉，各走兩輪，不得卡在原地。
async function expectTabSkipsMiddle(page, { close, confirm }) {
  for (let round = 1; round <= 2; round++) {
    await close.focus()
    await page.keyboard.press('Tab')
    await expect(confirm, `第 ${round} 輪：Tab 從關閉`).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(close, `第 ${round} 輪：Shift+Tab 從確認`).toBeFocused()
  }
}

test('視窗裡的輸入框被停用的 fieldset 包住：Tab 從關閉走到確認、Shift+Tab 從確認走到關閉', async ({ page }) => {
  const pageErrors = await openEntry(page)
  const controls = await openWithConfirm(page, 'fieldset')
  // 對照：fieldset 還沒停用時，Tab 從關閉會走到中間的輸入框。
  await controls.close.focus()
  await page.keyboard.press('Tab')
  await expect(controls.middle).toBeFocused()

  await controls.dialog.locator('fieldset').evaluate(fieldset => { fieldset.disabled = true })
  await expect(controls.middle).toBeDisabled()
  await expectTabSkipsMiddle(page, controls)
  expect(pageErrors).toEqual([])
})

test('視窗裡的控制項被隱藏但仍有版面矩形（visibility:hidden）：Tab 與 Shift+Tab 都跳過它', async ({ page }) => {
  const pageErrors = await openEntry(page)
  const controls = await openWithConfirm(page, 'input')
  await controls.close.focus()
  await page.keyboard.press('Tab')
  await expect(controls.middle).toBeFocused()

  await controls.middle.evaluate(input => { input.style.visibility = 'hidden' })
  expect(await controls.middle.evaluate(input => input.getClientRects().length)).toBeGreaterThan(0)
  await expectTabSkipsMiddle(page, controls)
  expect(pageErrors).toEqual([])
})

test('視窗裡的控制項呼叫 focus() 也拿不到焦點時，Tab 與 Shift+Tab 往同方向找下一個', async ({ page }) => {
  const pageErrors = await openEntry(page)
  const controls = await openWithConfirm(page, 'refuse')
  await expectTabSkipsMiddle(page, controls)
  expect(pageErrors).toEqual([])
})

test('視窗裡的控制項全部拿不到焦點、焦點又不在視窗裡時，按 Tab 焦點放到視窗本身', async ({ page }) => {
  const pageErrors = await openEntry(page)
  const controls = await openWithConfirm(page, 'refuse')
  await controls.dialog.evaluate(panel => {
    for (const control of panel.querySelectorAll('button, input')) control.focus = () => {}
    document.activeElement?.blur()
  })
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)

  await page.keyboard.press('Tab')
  await expect(controls.dialog).toBeFocused()
  expect(pageErrors).toEqual([])
})

test('疊兩層時按住 Esc：第一下只關上層，瀏覽器重複送出的 Esc 被攔下、不再關下層', async ({ page }) => {
  const pageErrors = await openEntry(page)
  const dialogs = page.locator('[role="dialog"]')
  // 記下每一次 Esc 的 repeat，確認第二下真的是重複送出的按鍵（不是兩次分開的按鍵）。
  await page.evaluate(() => {
    window.__escapeRepeats = []
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape') window.__escapeRepeats.push(event.repeat)
      if (event.key === 'Escape' && event.repeat) window.__repeatedEscape = event
    }, true)
  })
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await dialogs.first().evaluate(panel => {
    window.__lowerPanelRepeatedEscapes = 0
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape' && event.repeat) window.__lowerPanelRepeatedEscapes++
    }, true)
  })
  const opener = dialogs.first().getByRole('button', { name: '開第二層' })
  await opener.click()
  await expect(dialogs).toHaveCount(2)

  await page.keyboard.down('Escape')
  await page.keyboard.down('Escape')
  await page.keyboard.up('Escape')
  expect(await page.evaluate(() => window.__escapeRepeats)).toEqual([false, true])
  expect.soft(await page.evaluate(() => window.__repeatedEscape?.defaultPrevented)).toBe(true)
  expect.soft(await page.evaluate(() => window.__lowerPanelRepeatedEscapes)).toBe(0)
  await page.waitForTimeout(100)
  await expect(dialogs).toHaveCount(1)
  await expect(dialogs.first()).toContainText('測試視窗')
  await expect(opener).toBeFocused()
  expect(pageErrors).toEqual([])
})

// 頁面區只是關窗後焦點的落腳處，不能操作，不畫鍵盤焦點框；視窗裡的按鈕照常有焦點框。
function focusRing(locator) {
  return locator.evaluate(element => {
    const style = getComputedStyle(element)
    return { focusVisible: element.matches(':focus-visible'), outline: style.outlineStyle, boxShadow: style.boxShadow }
  })
}

test('Esc 關窗後焦點落在頁面區時不畫焦點框，視窗裡按鈕的鍵盤焦點框照常', async ({ page }) => {
  const pageErrors = await openEntry(page)
  await enterDemoClass(page)
  const indicator = page.locator('[data-sync-kind]')
  const dialogs = page.locator('[role="dialog"]')

  // 對照：視窗裡的按鈕用鍵盤拿到焦點時，外框與 box-shadow 焦點框都在。
  // 這個視窗開啟時焦點不在任何元件上，沒有記下開啟者，關掉後焦點落到頁面區。
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(dialogs).toHaveCount(1)
  await page.keyboard.press('Tab')
  const close = dialogs.getByRole('button', { name: '關閉' })
  await expect(close).toBeFocused()
  const buttonRing = await focusRing(close)
  expect(buttonRing.focusVisible).toBe(true)
  expect(buttonRing.outline).not.toBe('none')
  expect(buttonRing.boxShadow).not.toBe('none')

  // Esc 關窗後焦點落到頁面區目前那一頁。
  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)
  const mount = page.locator(PAGE_MOUNT)
  await expect(mount).toBeFocused()
  expect(await focusRing(mount)).toEqual({ focusVisible: true, outline: 'none', boxShadow: 'none' })

  // 那一頁也不在時落到頁面區本身，同樣不畫焦點框。
  await indicator.focus()
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await expect(dialogs).toHaveCount(1)
  await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
  await expect(page.locator(PAGE_MOUNT)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialogs).toHaveCount(0)
  const area = page.locator(PAGE_AREA)
  await expect(area).toBeFocused()
  expect(await focusRing(area)).toEqual({ focusVisible: true, outline: 'none', boxShadow: 'none' })
  expect(pageErrors).toEqual([])
})
