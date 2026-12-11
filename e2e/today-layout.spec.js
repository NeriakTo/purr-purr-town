import { expect, test } from '@playwright/test'
import { controlHitArea } from './appearance-hit-area.js'

// 今日任務（工作畫面第二欄）的版面：欄框的子元素與欄內捲動、首屏、任務卡尺寸與外觀、標題列、立體小圖。
// 狀態一律經測試入口（window.__pptTest）帶入；都等任務卡出現後才量。
const READY = '.ppt-app[data-app-status="ready"]'
const COL = '.ppt-work-page > [data-ppt-work-col="2"]'
const CARD = '.ppt-today-card'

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

// n 份今天截止的作業（人數照預設：全部待收）。
async function seedTasks(page, n) {
  const seeded = await page.evaluate(count => window.__pptTest.workPage.seedTodayTasks(Array.from({ length: count }, () => ({}))), n)
  await expect(page.locator(CARD)).toHaveCount(n)
  return seeded
}

// 稿上那三份作業：作業名與頁碼照稿，人數兩位數完成（準時 18、遲交 1、補交 1、請假 1、免交 1，其餘待收）。
async function seedThree(page) {
  const seeded = await page.evaluate(async () => {
    const { workPage, today } = window.__pptTest
    const counts = { on_time: 18, late: 1, makeup: 1, leave: 1, exempt: 1 }
    const result = await workPage.seedTodayTasks([{ counts, title: '數學習作' }, { counts, title: '國語習作' }, { counts, title: '社會習作' }])
    const pages = ['p.12', '第 3 課', '第 2 課']
    for (const [index, task] of result.tasks.entries()) {
      await today.setTaskFields({ taskId: task.key.task_id, changes: { page_text: pages[index], published_on: `2026-11-2${index}` } })
    }
    return result
  })
  await expect(page.locator(`${CARD} .ppt-today-card__name`)).toHaveText(['數學習作 p.12', '國語習作 第 3 課', '社會習作 第 2 課'])
  return seeded
}

const rectOf = (page, selector) => page.locator(selector).first().evaluate(element => element.getBoundingClientRect().toJSON())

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

const computed = (page, selector, properties) => page.locator(selector).first().evaluate((element, names) => {
  const style = getComputedStyle(element)
  return Object.fromEntries(names.map(name => [name, style.getPropertyValue(name)]))
}, properties)

// 計算後樣式逐項等於指定值；值是 var(…) 的先在同一頁換算。
async function expectStyle(page, selector, want, label) {
  const resolved = await resolveVars(page, Object.entries(want).filter(([, value]) => value.includes('var(')))
  const actual = await computed(page, selector, Object.keys(want))
  for (const [property, value] of Object.entries(want)) {
    expect(actual[property], `${label} 的 ${property}`).toBe(value.includes('var(') ? resolved[`${property}|${value}`] : value)
  }
}

for (const [width, height] of [[1180, 820], [1440, 900]]) {
  test(`欄位結構與欄內捲動（${width}×${height}）：子元素依序是標題列、發布新任務、任務卡清單（欄內捲動區）；12 份作業時欄固定在視窗內、清單捲得到最後一張`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height })
    await seedTasks(page, 12)
    const children = await page.locator(COL).evaluate(column => [...column.children].map(child => child.className))
    expect(children).toEqual(['ppt-today__title ppt-look-panel__head', 'ppt-look-btn ppt-look-btn--primary ppt-look-btn--lg ppt-today__publish', 'ppt-work-scroll ppt-today__list'])
    await page.evaluate(() => window.scrollTo(0, 300))
    const column = await rectOf(page, COL)
    expect(column.top, '第二欄上緣').toBeGreaterThanOrEqual(0)
    expect(column.bottom, '第二欄下緣').toBeLessThanOrEqual(height)
    for (const selector of ['.ppt-today__title', '.ppt-today__publish']) {
      const rect = await rectOf(page, selector)
      expect(rect.y, selector).toBeGreaterThanOrEqual(0)
      expect(rect.bottom, selector).toBeLessThanOrEqual(height)
    }
    const list = await page.locator('.ppt-today__list').evaluate(area => {
      area.scrollTop = area.scrollHeight
      return { overflowY: getComputedStyle(area).overflowY, top: area.scrollTop, max: area.scrollHeight - area.clientHeight, bottom: area.getBoundingClientRect().bottom }
    })
    expect(list.overflowY).toBe('auto')
    expect(list.max).toBeGreaterThan(0)
    expect(list.top).toBe(list.max)
    const last = await page.locator(CARD).last().evaluate(card => card.getBoundingClientRect().bottom)
    expect(last, '最後一張卡下緣在清單裡').toBeLessThanOrEqual(list.bottom)
    expect(last, '最後一張卡下緣在欄裡').toBeLessThanOrEqual(column.bottom)
    expect(pageErrors).toEqual([])
  })

  test(`首屏（${width}×${height}，沒有橫幅、捲動位置 0、25 人、今天 3 份作業）：標題列、發布新任務、前 3 張任務卡完整在視窗內`, async ({ page }) => {
    await openWorkPage(page, { width, height })
    await seedThree(page)
    await expect(page.locator('[data-banner]')).toHaveCount(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await expect(page.locator('.ppt-plaza-card')).toHaveCount(25)
    const rects = [await rectOf(page, '.ppt-today__title'), await rectOf(page, '.ppt-today__publish'),
      ...await page.locator(CARD).evaluateAll(cards => cards.slice(0, 3).map(card => card.getBoundingClientRect().toJSON()))]
    expect(rects).toHaveLength(5)
    for (const rect of rects) {
      expect(rect.top).toBeGreaterThanOrEqual(0)
      expect(rect.left).toBeGreaterThanOrEqual(0)
      expect(rect.bottom).toBeLessThanOrEqual(height)
      expect(rect.right).toBeLessThanOrEqual(width)
    }
  })
}

for (const width of [1180, 1163, 1440]) {
  test(`任務卡（寬度 ${width}）：類型標籤和任務名同列、下一列顯示進度，更多圖示鈕；待送標記不改變卡高`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height: 900 })
    const seeded = await seedThree(page)
    const cards = page.locator(CARD)
    for (const card of await cards.all()) {
      const head = card.locator('.ppt-today-card__head')
      const detail = card.locator('.ppt-today-card__detail')
      await expect(head.locator('.ppt-today-card__type')).toHaveText('作業')
      await expect(detail.locator('b')).toHaveText(['3', '20/23'])
      await expect(detail.locator('.ppt-today-card__dot')).toHaveCount(2)
      await expect(card.locator('.ppt-today-card__body')).toHaveAccessibleName(/，截止今天，待收 3，完成 20\/23$/)
      const [type, name, meta, outer] = await Promise.all([
        head.locator('.ppt-today-card__type').boundingBox(), head.locator('.ppt-today-card__name').boundingBox(),
        detail.boundingBox(), card.boundingBox(),
      ])
      expect(name.x).toBeGreaterThanOrEqual(type.x + type.width)
      expect(name.y).toBeCloseTo(type.y, 1)
      expect(meta.y).toBeGreaterThan(type.y + type.height)
      expect(meta.height % 18).toBe(0)
      expect(meta.height).toBe(18)
      expect(outer.height).toBe(22 + 4 + 18 + 24 + 2)
    }

    await expectStyle(page, CARD, {
      'background-color': 'var(--ppt-look-card)', 'border-top-color': 'var(--ppt-look-line)', 'border-top-width': '1px',
      'border-top-style': 'solid', 'border-top-left-radius': '12px', 'box-shadow': 'var(--ppt-look-shadow-1)',
      'padding-top': '12px', 'padding-left': '14px', 'column-gap': '4px',
    }, '卡片')
    await expectStyle(page, '.ppt-today__list', { 'row-gap': '10px' }, '卡片間距')
    await expectStyle(page, CARD + ' .ppt-today-card__body', {
      'background-color': 'rgba(0, 0, 0, 0)', 'border-top-width': '0px', 'box-shadow': 'none', 'row-gap': '4px',
    }, '主體')
    await expectStyle(page, CARD + ' .ppt-today-card__type', {
      height: '22px', 'border-top-left-radius': '6px', 'font-size': '13px', 'font-weight': '600',
    }, '類型標籤')
    await expectStyle(page, CARD + ' .ppt-today-card__name', { 'font-size': '15px', 'font-weight': '700', color: 'var(--ppt-look-text)' }, '作業名')
    await expectStyle(page, CARD + ' .ppt-today-card__detail', { 'font-size': '13px', 'font-weight': '400', color: 'var(--ppt-look-text-2)' }, '第二行')
    await expectStyle(page, CARD + ' .ppt-today-card__detail b', { 'font-weight': '700' }, '進度數字')
    await expectStyle(page, CARD + ' .ppt-today-card__dot', { width: '3px', height: '3px', 'border-top-left-radius': '50%' }, '分隔點')

    const geometry = await cards.first().evaluate(card => {
      const outer = card.getBoundingClientRect()
      const body = card.querySelector('.ppt-today-card__body').getBoundingClientRect()
      const more = card.querySelector('.ppt-today-card__more').getBoundingClientRect()
      return { bodyOffset: body.left - outer.left, gap: more.left - body.right, moreWidth: more.width, moreHeight: more.height, bodyHeight: body.height }
    })
    expect(geometry.bodyOffset).toBeCloseTo(14 + 1, 1)
    expect(geometry.gap).toBeCloseTo(4, 1)
    expect(geometry.moreWidth).toBe(32)
    expect(geometry.moreHeight).toBe(32)
    expect(geometry.bodyHeight).toBeGreaterThanOrEqual(44)
    const moreHitArea = await cards.first().getByRole('button', { name: '更多', exact: true }).evaluate(controlHitArea)
    // 基準可點範圍（12/8 晚修訂）：左側 4px 的間距各取一半，右側可延伸 6px。
    expect(moreHitArea.width).toBe(geometry.moreWidth + geometry.gap / 2 + 6)
    expect(moreHitArea.height).toBeGreaterThanOrEqual(44)

    await page.evaluate(id => window.__pptTest.today.pendTaskUpdate({ taskId: id, changes: { title: '國語習作' } }), seeded.tasks[1].key.task_id)
    await expect(page.locator(`${CARD} .ppt-today-card__queued`)).toHaveCount(1)
    const heights = await page.locator(CARD).evaluateAll(list => list.map(card => card.getBoundingClientRect().height))
    expect(heights[1], '帶待送標記的卡').toBeCloseTo(heights[0], 1)
    expect(pageErrors).toEqual([])
  })
}

for (const width of [1440, 1180, 1024, 820, 390]) {
  test(`標題列（寬度 ${width}）：左邊 20×20 立體小圖加「今日任務」、右邊 32 見方的投影模式鈕，一列、高 32；外觀是指定變數的值`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height: 900 })
    const heading = page.locator('.ppt-today__heading')
    await expect(heading).toHaveText('今日任務')
    expect(await heading.locator('.ppt-icon').evaluate(element => element.getBoundingClientRect().toJSON())).toMatchObject({ width: 20, height: 20 })
    const projection = page.getByRole('button', { name: '投影模式', exact: true })
    await expect(projection).toHaveAttribute('title', '投影模式')
    await expect(projection).toHaveClass(/ppt-today__projection/)
    const [title, headingBox, button, column] = await Promise.all([
      rectOf(page, '.ppt-today__title'), heading.evaluate(element => element.getBoundingClientRect().toJSON()),
      projection.evaluate(element => element.getBoundingClientRect().toJSON()),
      page.locator(COL).evaluate(element => {
        const rect = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return { left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft), right: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight) }
      }),
    ])
    expect(title.height).toBe(32)
    expect(button).toMatchObject({ width: 32, height: 32 })
    const hitArea = await projection.evaluate(controlHitArea)
    expect(hitArea.width).toBeGreaterThanOrEqual(44)
    expect(hitArea.height).toBeGreaterThanOrEqual(44)
    for (const rect of [headingBox, button]) {
      expect(rect.top, '同一列').toBeGreaterThanOrEqual(title.top)
      expect(rect.bottom, '同一列').toBeLessThanOrEqual(title.bottom)
    }
    expect(headingBox.left).toBeCloseTo(column.left, 1)
    expect(button.right).toBeCloseTo(column.right, 1)
    expect(button.left).toBeGreaterThan(headingBox.right)
    await expectStyle(page, '.ppt-today__title', { 'min-height': '32px', 'column-gap': '8px' }, '標題列')
    await expectStyle(page, '.ppt-today__heading', { 'font-size': width < 1280 ? '17px' : '18px', 'font-weight': '700', color: 'var(--ppt-look-text)', 'column-gap': '8px' }, '今日任務')
    await expectStyle(page, '.ppt-today__projection', {
      'background-color': 'rgba(0, 0, 0, 0)', 'border-top-width': '0px',
      'border-top-left-radius': '8px', 'box-shadow': 'none',
    }, '投影模式鈕')
    await projection.hover()
    await expectStyle(page, '.ppt-today__projection', { 'background-color': 'var(--ppt-look-gray-tint)' }, '滑過的投影模式鈕')
    await expectStyle(page, '.ppt-today__publish', {
      height: '40px', 'border-top-left-radius': '12px', 'font-size': '15px', 'font-weight': '700',
    }, '發布新任務')
    expect(pageErrors).toEqual([])
  })
}

test.describe('像素比 2', () => {
  test.use({ deviceScaleFactor: 2 })

  test('立體小圖：像素比 2 載 @2x 檔', async ({ page }) => {
    await openWorkPage(page)
    for (const selector of ['.ppt-today__heading img', '.ppt-today__projection img']) {
      await page.waitForFunction(target => document.querySelector(target)?.complete, selector)
      expect(await page.locator(selector).evaluate(img => img.currentSrc), selector).toMatch(/\/assets\/(today-tasks|projection)@2x-[\w-]+\.png$/)
    }
  })
})

test('立體小圖：像素比 1 載 1 倍檔、顯示 20×20；圖片請求被攔下時格子寬高不變、沒有破圖、字與按鈕名稱還在', async ({ page, context }) => {
  await openWorkPage(page)
  const icons = { '.ppt-today__heading .ppt-icon': /\/assets\/today-tasks-[\w-]+\.png$/, '.ppt-today__projection .ppt-icon': /\/assets\/projection-[\w-]+\.png$/ }
  for (const [selector, pattern] of Object.entries(icons)) {
    await page.waitForFunction(target => document.querySelector(`${target} img`)?.complete, selector)
    const info = await page.locator(selector).evaluate(element => ({ ...element.getBoundingClientRect().toJSON(), src: element.querySelector('img').currentSrc }))
    expect(info).toMatchObject({ width: 20, height: 20 })
    expect(info.src).toMatch(pattern)
  }

  const blocked = await context.newPage()
  let aborted = 0
  await blocked.route(/\/assets\/(today-tasks|projection)/, route => { aborted += 1; return route.abort() })
  await openWorkPage(blocked)
  await expect(blocked.locator('.ppt-today__title .ppt-icon img')).toHaveCount(0)
  expect(aborted).toBeGreaterThanOrEqual(2)
  for (const selector of Object.keys(icons)) {
    expect(await blocked.locator(selector).evaluate(element => element.getBoundingClientRect().toJSON())).toMatchObject({ width: 20, height: 20 })
  }
  await expect(blocked.locator('.ppt-today__heading')).toHaveText('今日任務')
  const projection = blocked.getByRole('button', { name: '投影模式', exact: true })
  expect(await projection.evaluate(element => element.getBoundingClientRect().toJSON())).toMatchObject({ width: 32, height: 32 })
  const hitArea = await projection.evaluate(controlHitArea)
  expect(hitArea.width).toBeGreaterThanOrEqual(44)
  expect(hitArea.height).toBeGreaterThanOrEqual(44)
})
