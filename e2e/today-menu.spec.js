import { expect, test } from '@playwright/test'
import { DEFAULT_SUBJECTS, DEFAULT_TASK_TYPES } from '../src/revamp/today/today-model.js'

// 今日任務的「更多」選單、六個入口、鍵盤焦點與畫面文字。
// 沒有點收紀錄時，更多保留三個既有入口。有紀錄的任務另由點收結果測試驗證。
const READY = '.ppt-app[data-app-status="ready"]'
const COL = '.ppt-work-page > [data-ppt-work-col="2"]'
const CARD = '.ppt-today-card'
const MORE = '.ppt-today-card__more'
const MENU = '[role="menu"]'
const ITEMS = ['標記要訂正', '編輯', '作廢']
const PRESSES = ['滑鼠', 'Enter', '空白鍵']

async function openWorkPage(page, { width = 1180, height = 820 } = {}) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.today && window.__pptTest?.workPage))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
  await page.mouse.move(0, 0)
  return pageErrors
}

// 稿上那三份作業，第二份帶一筆改作業的待送（作業名不變）。
async function seedThree(page) {
  const seeded = await page.evaluate(async () => {
    const { workPage, today } = window.__pptTest
    const counts = { on_time: 18, late: 1, makeup: 1, leave: 1, exempt: 1 }
    const result = await workPage.seedTodayTasks([{ counts, title: '數學習作' }, { counts, title: '國語習作' }, { counts, title: '社會習作' }])
    const pages = ['p.12', '第 3 課', '第 2 課']
    for (const [index, task] of result.tasks.entries()) {
      await today.setTaskFields({ taskId: task.key.task_id, changes: { page_text: pages[index], published_on: `2026-11-2${index}` } })
    }
    await today.pendTaskUpdate({ taskId: result.tasks[1].key.task_id, changes: { title: '國語習作' } })
    return result
  })
  await expect(page.locator(`${CARD} .ppt-today-card__name`)).toHaveText(['數學習作 p.12', '國語習作 第 3 課', '社會習作 第 2 課'])
  await expect(page.locator('.ppt-today-card__queued')).toHaveCount(1)
  return seeded
}

// 再造 n 份今天截止的作業，造完後畫面上共有 total 張卡。
async function seedMany(page, n, total = n) {
  await page.evaluate(count => window.__pptTest.workPage.seedTodayTasks(Array.from({ length: count }, (_, index) => ({ title: `測試作業${String(index + 1).padStart(2, '0')}` }))), n)
  await expect(page.locator(CARD)).toHaveCount(total)
}

async function press(page, locator, how) {
  if (how === '滑鼠') return locator.click()
  await locator.focus()
  return page.keyboard.press(how === 'Enter' ? 'Enter' : 'Space')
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

// 選單的位置與每一項：都在視窗內，中心點用 elementFromPoint 點到的就是那一項。
const menuCheck = page => page.locator(MENU).evaluate(menu => {
  const rect = menu.getBoundingClientRect()
  const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }
  const items = [...menu.querySelectorAll('[role="menuitem"]')].map(item => {
    const box = item.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    return { text: item.textContent, width: box.width, height: box.height, hit: hit === item || item.contains(hit) }
  })
  return { rect: rect.toJSON(), viewport, items, inColumn: menu.parentElement.matches('[data-ppt-work-col="2"]'), inScroll: Boolean(menu.closest('.ppt-work-scroll')) }
})

function expectMenuUsable(check, label) {
  expect(check.items.map(item => item.text), label).toEqual(ITEMS)
  for (const item of check.items) {
    expect(Math.min(item.width, item.height), `${label}：${item.text} 的大小`).toBeGreaterThanOrEqual(44)
    expect(item.hit, `${label}：${item.text} 點得到`).toBe(true)
  }
  expect(check.rect.top, label).toBeGreaterThanOrEqual(0)
  expect(check.rect.left, label).toBeGreaterThanOrEqual(0)
  expect(check.rect.bottom, label).toBeLessThanOrEqual(check.viewport.height)
  expect(check.rect.right, label).toBeLessThanOrEqual(check.viewport.width)
  expect(check.rect.width).toBe(220)
  expect(check.inColumn, `${label}：選單是欄框的子元素`).toBe(true)
  expect(check.inScroll, `${label}：選單不在捲動區裡`).toBe(false)
}

for (const width of [1180, 390]) {
  test(`更多選單（寬度 ${width}）：無點收紀錄時三項依序，其餘定位、觸控面積與復焦照常`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height: 820 })
    await seedThree(page)
    const more = page.locator(MORE).first()
    await expect(more).toHaveAttribute('aria-haspopup', 'menu')
    await expect(page.locator('[role="menuitem"]')).toHaveCount(0)
    for (const how of PRESSES) {
      await press(page, more, how)
      await expect(page.locator(MENU), how).toHaveCount(1)
      await expect(more).toHaveAttribute('aria-expanded', 'true')
      await expect(page.locator('[role="menuitem"]')).toHaveText(ITEMS)
      await expect(page.locator('[role="menuitem"]').first(), `${how}：打開後焦點在第一項`).toBeFocused()
      expectMenuUsable(await menuCheck(page), how)
      const right = await more.evaluate(element => element.getBoundingClientRect().right)
      expect((await menuCheck(page)).rect.right, '選單右緣對齊「更多」右緣').toBeCloseTo(right, 1)
      await page.keyboard.press('Escape')
      await expect(page.locator(MENU)).toHaveCount(0)
      await expect(more).toHaveAttribute('aria-expanded', 'false')
      await expect(more, `${how}：Esc 後焦點`).toBeFocused()
    }

    // 上下鍵在項目間移動，Tab 關閉並從「更多」接著往下走
    await more.click()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: '編輯' })).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('menuitem', { name: '作廢' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator(MENU)).toHaveCount(0)
    await expect(page.locator(`${CARD} .ppt-today-card__body`).nth(1)).toBeFocused()

    // 點選單外關閉
    await more.click()
    await expect(page.locator(MENU)).toHaveCount(1)
    await page.locator('.ppt-today__heading').click()
    await expect(page.locator(MENU)).toHaveCount(0)

    // 一次只開一個：第一張的選單開著時，最後一張的「更多」收到點擊（不經滑鼠位置，選單可能正好蓋在它上面），換成最後一張的選單
    await more.click()
    await page.locator(MORE).last().dispatchEvent('click')
    await expect(page.locator(MENU)).toHaveCount(1)
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator(MORE).last()).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Escape')
    if (width >= 1024) {
      // 寬畫面上選單往下開、蓋不到上面那顆：最後一張的選單開著時用滑鼠按第一張的「更多」，換成第一張的選單
      await page.locator(MORE).last().click()
      await more.click()
      await expect(page.locator(MENU)).toHaveCount(1)
      await expect(page.locator(MORE).last()).toHaveAttribute('aria-expanded', 'false')
      await expect(more).toHaveAttribute('aria-expanded', 'true')
      await more.click()
    }
    await expect(page.locator(MENU)).toHaveCount(0)
    await expect(page.locator(`${MORE}[aria-expanded="true"]`)).toHaveCount(0)
    expect(pageErrors).toEqual([])
  })

  test(`更多選單的位置（寬度 ${width}）：一份作業、12 份作業的第一張與清單捲到底的最後一張，選單整個在視窗內、每一項都點得到（沒被捲動區裁掉、沒被第三欄蓋住）`, async ({ page }) => {
    await openWorkPage(page, { width, height: 820 })
    await seedMany(page, 1)
    await page.locator(MORE).first().click()
    expectMenuUsable(await menuCheck(page), '一份作業')
    await page.keyboard.press('Escape')

    await seedMany(page, 11, 12)
    if (width >= 1024) {
      await expectColumnToStayOnScreen(page)
    }
    await page.locator(MORE).first().click()
    expectMenuUsable(await menuCheck(page), '第一張')
    await page.keyboard.press('Escape')
    await page.locator('.ppt-today__list').evaluate(area => { area.scrollTop = area.scrollHeight })
    await page.locator(MORE).last().scrollIntoViewIfNeeded()
    await page.locator(MORE).last().click()
    const last = await menuCheck(page)
    expectMenuUsable(last, '最後一張')
    const lastMore = await page.locator(MORE).last().evaluate(element => element.getBoundingClientRect().toJSON())
    expect(last.rect.bottom <= lastMore.top || last.rect.top >= lastMore.bottom, '選單不蓋住「更多」').toBe(true)
  })
}

async function expectColumnToStayOnScreen(page) {
  const column = page.locator(COL)
  await page.evaluate(() => window.scrollTo(0, 300))
  const box = await column.boundingBox()
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height)
}

test('捲動卡片清單時選單關閉（1180×820，12 份作業，欄固定）', async ({ page }) => {
  await openWorkPage(page)
  await seedMany(page, 12)
  await expectColumnToStayOnScreen(page)
  await page.locator(MORE).first().click()
  await expect(page.locator(MENU)).toHaveCount(1)
  await page.locator('.ppt-today__list').evaluate(area => { area.scrollTop = 120 })
  await expect(page.locator(MENU)).toHaveCount(0)
  await expect(page.locator(MORE).first()).toBeFocused()
})

const ENTRIES = [
  { name: '投影模式鈕', opener: page => page.locator('.ppt-today__projection'), title: '投影模式', size: 'fullscreen' },
  { name: '任務卡主體', opener: page => page.locator('.ppt-today-card__body').first(), title: '數學習作 p.12', size: 'm' },
  ...ITEMS.map((item, index) => ({ name: `更多的${item}`, item, index, title: item, size: item === '標記要訂正' || item === '作廢' ? 's' : 'm' })),
]

async function openEntry(page, entry, how) {
  if (!entry.item) {
    const opener = entry.opener(page)
    await press(page, opener, how)
    return opener
  }
  const more = page.locator(MORE).first()
  await more.click()
  await expect(page.locator('[role="menuitem"]').first()).toBeFocused()
  if (how === '滑鼠') {
    await page.getByRole('menuitem', { name: entry.item, exact: true }).click()
  } else {
    for (let step = 0; step < entry.index; step++) await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: entry.item, exact: true })).toBeFocused()
    await page.keyboard.press(how === 'Enter' ? 'Enter' : 'Space')
  }
  return more
}

test('無點收紀錄的五個入口可用滑鼠、Enter、空白鍵開啟，離開或關閉後復焦且不產生待送', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  await page.evaluate(async () => {
    const { workPage, today } = window.__pptTest
    const task = (await workPage.seedTodayTasks([{ title: '數學習作' }])).tasks[0]
    await today.setTaskFields({ taskId: task.key.task_id, changes: { page_text: 'p.12' } })
  })
  await expect(page.locator('.ppt-today-card__body .ppt-today-card__name')).toHaveText(['數學習作 p.12'])
  const sync = page.locator('.ppt-work-topbar [data-sync-kind]')
  const syncBefore = await sync.evaluateAll(markers => markers.map(marker => [marker.dataset.syncKind, marker.textContent]))
  const dialog = page.locator('[role="dialog"]')
  for (const entry of ENTRIES) {
    for (const how of PRESSES) {
      const opener = await openEntry(page, entry, how)
      if (entry.name === '任務卡主體') {
        await expect(page.getByRole('heading', { name: `點收：${entry.title}` })).toBeFocused()
        const mark = page.locator('.ppt-checkin-card__mark').first()
        await mark.click()
        await expect(mark).toHaveAttribute('aria-pressed', 'true')
        expect(await sync.evaluateAll(markers => markers.map(marker => [marker.dataset.syncKind, marker.textContent]))).toEqual(syncBefore)
        await mark.click()
        await expect(mark).toHaveAttribute('aria-pressed', 'false')
        await expect(dialog).toHaveCount(0)
        await expect(page.locator('[data-page]')).toHaveAttribute('data-page', 'work')
        await page.getByRole('button', { name: '離開', exact: true }).click()
        await expect(opener, `${entry.name}／${how} 離開後焦點`).toBeFocused()
        continue
      }
      await expect(dialog, `${entry.name}／${how}`).toHaveCount(1)
      await expect(page.locator(MENU), '開視窗前選單已關').toHaveCount(0)
      await expect(dialog.locator('.ppt-dialog__title')).toHaveText(entry.title)
      await expect(dialog).toHaveClass(new RegExp(`ppt-dialog--${entry.size}\\b`))
      if (entry.name === '投影模式鈕') {
        await expect(dialog.locator('.ppt-dialog__body')).toHaveCount(1)
        await expect(dialog.getByText('今日無作業，放學囉！')).toBeVisible()
      } else if (entry.item === '標記要訂正') {
        await expect(dialog.locator('.ppt-dialog__body')).toHaveCount(1)
        await expect(dialog.getByLabel('期限（選填）')).toBeVisible()
        await expect(dialog.getByLabel('備註（選填）')).toBeVisible()
        await expect(dialog.getByRole('button', { name: '送出 25 人', exact: true })).toBeEnabled()
      } else if (entry.item === '作廢') {
        await expect(dialog.locator('.ppt-dialog__body')).toHaveCount(1)
        await expect(dialog.getByRole('radio', { name: '照原金額退回' })).toBeVisible()
        await expect(dialog.getByRole('radio', { name: '不退' })).toBeVisible()
        await expect(dialog.getByRole('button', { name: '作廢', exact: true })).toBeDisabled()
      } else {
        await expect(dialog.locator('.ppt-dialog__body')).toHaveCount(1)
        await expect(dialog.getByLabel('任務名稱', { exact: true })).toHaveValue('數學習作')
        await expect(dialog.getByLabel('任務類型', { exact: true })).toHaveValue('作業')
        await expect(dialog.getByLabel('頁碼', { exact: true })).toHaveValue('p.12')
        await expect(dialog.getByLabel('截止日', { exact: true })).not.toHaveValue('')
        await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeVisible()
        await expect(dialog.getByRole('button', { name: '儲存變更', exact: true })).toBeVisible()
        await expect(dialog.getByText('指派對象')).toHaveCount(0)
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

test('焦點：用 Tab 從頁首往下，第二欄依序是投影模式、發布新任務、每張卡的主體與「更多」；都是可見的焦點框，卡片類型標籤照留', async ({ page }) => {
  await openWorkPage(page)
  await seedThree(page)
  const want = await resolveVars(page, [
    ['outline-color', 'var(--ppt-button-focus)'],
    ['box-shadow', '0 4px 0 var(--ppt-button-base)'],
    ['box-shadow', 'var(--ppt-look-focus)'],
    ['box-shadow', 'var(--ppt-look-shadow-1)'],
  ])
  const ring = { outlineColor: want['outline-color|var(--ppt-button-focus)'], outlineStyle: 'solid', outlineWidth: '2px', visible: true }
  const buttonRing = { ...ring, shadow: want['box-shadow|0 4px 0 var(--ppt-button-base)'] }
  const lookRing = { outlineStyle: 'none', outlineWidth: '0px', shadow: want['box-shadow|var(--ppt-look-focus)'], visible: true }
  const cardShadow = want['box-shadow|var(--ppt-look-shadow-1)']

  await page.locator('body').click({ position: { x: 1, y: 1 } })
  await tabTo(page, '.ppt-today__projection')
  const order = [await page.evaluate(() => document.activeElement.className)]
  expect(await focusStyle(page.locator('.ppt-today__projection'))).toMatchObject(lookRing)
  for (let step = 0; step < 7; step++) {
    await page.keyboard.press('Tab')
    order.push(await page.evaluate(() => document.activeElement.className))
  }
  expect(order).toEqual([
    'ppt-look-icon-btn ppt-today__projection', 'ppt-look-btn ppt-look-btn--primary ppt-look-btn--lg ppt-today__publish',
    ...Array(3).fill(['ppt-today-btn ppt-today-card__body', 'ppt-look-icon-btn ppt-today-card__more']).flat(),
  ])
  await page.keyboard.press('Shift+Tab')
  const lastBody = page.locator('.ppt-today-card__body').last()
  await expect(lastBody).toBeFocused()
  expect(await focusStyle(lastBody)).toMatchObject(lookRing)
  expect(await page.locator(CARD).last().evaluate(card => getComputedStyle(card).boxShadow), '主體拿到焦點時保留卡片陰影').toBe(cardShadow)
  await expect(page.locator(CARD).last().locator('.ppt-today-card__type')).toBeVisible()
  await page.keyboard.press('Tab')
  const lastMore = page.locator(MORE).last()
  expect(await focusStyle(lastMore)).toMatchObject(lookRing)
  expect(await page.locator(CARD).last().evaluate(card => getComputedStyle(card).boxShadow), '「更多」拿到焦點時保留卡片陰影').toBe(cardShadow)
  await expect(page.locator(CARD).last().locator('.ppt-today-card__type')).toBeVisible()

  await page.locator('body').click({ position: { x: 1, y: 1 } })
  await tabTo(page, '.ppt-today__publish')
  expect(await focusStyle(page.locator('.ppt-today__publish'))).toMatchObject(lookRing)
  await page.keyboard.press('Enter')
  await tabTo(page, '.ppt-today-form__actions .ppt-today-btn:not(.ppt-today-btn--primary)')
  expect(await focusStyle(page.locator('.ppt-today-form').getByRole('button', { name: '取消', exact: true })), '取消').toEqual(buttonRing)
})

// 畫面文字的封閉清單：看得到的字、提示文字、按鈕名稱與替身視窗標題只能是這些，加上資料本身（作業名、任務類型、數字）。
const FIXED = [
  '今日任務', '發布新任務', '任務名稱', '任務類型', '頁碼', '截止日', '科目（選填）', '在家自學', '寫座號，不寫姓名或綽號', '今日發布，可調整截止日期',
  '取消', '發布', '更多', '標記要訂正', '編輯', '作廢', '訂正追蹤', '目前沒有訂正',
]
const TITLES = ['投影模式', '待送']
const DETAIL = /^(截止今天|待收|完成|\d+\/\d+)$/

test('畫面文字：第二欄看得到的字、提示文字、按鈕名稱與替身視窗標題都在封閉清單裡（加上作業名、任務類型、數字），沒有說明句、預留字樣、圖例、版本名稱、規劃用語', async ({ page }) => {
  await openWorkPage(page)
  await seedThree(page)
  await page.locator('.ppt-today__publish').click()
  await page.locator(MORE).first().click()
  await expect(page.locator(MENU)).toHaveCount(1)
  const collect = () => page.locator(COL).evaluate(root => {
    const texts = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) if (walker.currentNode.textContent.trim()) texts.push(walker.currentNode.textContent.trim())
    return {
      texts,
      titles: [...root.querySelectorAll('[title]')].map(element => ({
        title: element.getAttribute('title'), more: element.matches('.ppt-today-card__more'),
      })),
      labels: [...root.querySelectorAll('[aria-label]')].map(element => element.getAttribute('aria-label')),
      placeholders: root.querySelectorAll('[placeholder]').length,
      names: [...root.querySelectorAll('.ppt-today-card__name')].map(element => element.textContent),
    }
  })
  const full = await collect()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__pptTest.plaza.updateStudent(7, { exempt_subjects: ['國語'] }))
  await page.getByRole('radio', { name: '國語', exact: true }).click()
  const exemptions = page.getByRole('button', { name: '不用交 1 人', exact: true })
  await exemptions.click()
  const partial = await collect()
  await exemptions.click()
  const collected = {
    ...full,
    texts: [...full.texts, ...partial.texts],
    titles: [...full.titles, ...partial.titles],
    labels: [...full.labels, ...partial.labels],
  }
  const names = new Set(collected.names)
  expect(names).toEqual(new Set(['數學習作 p.12', '國語習作 第 3 課', '社會習作 第 2 課']))
  const allowed = text => FIXED.includes(text) || names.has(text) || DEFAULT_TASK_TYPES.includes(text) || DETAIL.test(text) || DEFAULT_SUBJECTS.includes(text) || /^(不用交 \d+ 人|測試\d{2}|\d+)$/.test(text)
  expect(collected.texts.filter(text => !allowed(text))).toEqual([])
  expect(collected.titles.filter(({ title, more }) => more ? title !== '更多' : !TITLES.includes(title) && !/^測試\d+$/.test(title))).toEqual([])
  for (const label of collected.labels) {
    if (label === '投影模式' || label === '更多' || /^\d+ 號 測試\d+$/.test(label)) continue
    const match = /^(.+)，(截止今天，待收 \d+，完成 \d+\/\d+)(，待送)?$/.exec(label)
    expect(match, label).not.toBeNull()
    expect(names.has(match[1]), label).toBe(true)
  }
  expect(collected.placeholders).toBe(0)

  // 替身視窗的標題
  if (await page.locator(MENU).count()) await page.keyboard.press('Escape')
  const dialogTitles = []
  for (const opener of [page.locator('.ppt-today__projection'), page.locator('.ppt-today-card__body').first()]) {
    await opener.click()
    if (await opener.getAttribute('class').then(value => value.includes('ppt-today-card__body'))) {
      await expect(page.getByRole('heading', { name: '點收：數學習作 p.12', exact: true })).toBeVisible()
      await expect(opener.locator('.ppt-today-card__detail')).toHaveText('點收中｜已標 0 人')
      await page.locator('.ppt-checkin-card__mark:not([aria-disabled="true"])').first().click()
      await expect(opener.locator('.ppt-today-card__detail')).toHaveText('點收中｜已標 1 人')
      await page.getByRole('button', { name: '離開', exact: true }).click()
      await expect(opener.locator('.ppt-today-card__detail')).toHaveText('點收到一半，已標 1 人')
      continue
    }
    dialogTitles.push(await page.locator('.ppt-dialog__title').textContent())
    await page.keyboard.press('Escape')
  }
  for (const item of ITEMS) {
    await page.locator(MORE).first().click()
    await page.getByRole('menuitem', { name: item, exact: true }).click()
    dialogTitles.push(await page.locator('.ppt-dialog__title').textContent())
    if (item === '編輯') {
      const edit = page.getByRole('dialog', { name: '編輯', exact: true })
      await expect(edit.getByRole('button', { name: '關閉', exact: true })).toBeVisible()
      await expect(edit.getByText('寫座號，不寫姓名或綽號', { exact: true })).toHaveCount(2)
      await expect(edit.getByLabel('頁碼', { exact: true })).toHaveAttribute('placeholder', '可空白')
      await expect(edit.getByRole('button', { name: '取消', exact: true })).toBeVisible()
      await expect(edit.getByRole('button', { name: '儲存變更', exact: true })).toBeVisible()
      const portal = await edit.evaluate(node => ({
        text: node.innerText, titles: [...node.querySelectorAll('[title]')].map(item => item.title),
        labels: [...node.querySelectorAll('[aria-label]')].map(item => item.getAttribute('aria-label')),
        placeholders: [...node.querySelectorAll('[placeholder]')].map(item => item.placeholder),
      }))
      expect(portal.text.split(/\n/).map(value => value.trim()).filter(Boolean)
        .filter(value => ![...FIXED, ...DEFAULT_TASK_TYPES, '×', '儲存變更', '關閉'].includes(value))).toEqual([])
      expect(portal.titles.filter(value => value !== '關閉')).toEqual([])
      expect(portal.labels.filter(value => value !== '關閉')).toEqual([])
      expect(portal.placeholders).toEqual(['可空白'])
    }
    await page.keyboard.press('Escape')
  }
  expect(dialogTitles).toEqual(['投影模式', ...ITEMS])
  const everything = [...collected.texts, ...collected.titles, ...collected.labels, ...dialogTitles].join('\n')
  expect(everything).not.toMatch(/預留|說明|圖例|版本|階段|聯絡簿|可空白|暫無|開始點收|點卡|：/)
})
