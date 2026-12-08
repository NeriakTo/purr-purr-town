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
  test(`欄位結構與欄內捲動（${width}×${height}）：子元素依序是標題列、發布新任務、任務卡清單（欄內捲動區）；12 份作業捲到欄固定後欄不超出視窗、清單捲得到最後一張`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height })
    await seedTasks(page, 12)
    const children = await page.locator(COL).evaluate(column => [...column.children].map(child => child.className))
    expect(children).toEqual(['ppt-today__title', 'ppt-today__publish', 'ppt-work-scroll ppt-today__list'])
    await page.evaluate(() => window.scrollTo(0, 300))
    await expect.poll(async () => Math.round((await rectOf(page, COL)).y)).toBe(16)
    const column = await rectOf(page, COL)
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

const taskFace = 'var(--ppt-task-type-blue-soft)'
for (const [width, cardHeight, lines] of [[1180, 72, 2], [1163, 72, 2], [1440, 58, 1]]) {
  test(`任務卡（寬度 ${width}）：卡高 ${cardHeight}、第二行 ${lines} 行；外觀是指定變數的值；窄條和主體不重疊；待送標記不改變卡高`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height: 900 })
    const seeded = await seedThree(page)
    const cards = await page.locator(CARD).evaluateAll(list => list.map(card => {
      const detail = card.querySelector('.ppt-today-card__detail')
      return {
        height: card.getBoundingClientRect().height,
        lines: Math.round(detail.getBoundingClientRect().height / parseFloat(getComputedStyle(detail).lineHeight)),
        detail: detail.textContent,
      }
    }))
    for (const card of cards) {
      expect(Math.abs(card.height - cardHeight), `卡高 ${card.height}`).toBeLessThanOrEqual(1)
      expect(card.lines).toBe(lines)
      expect(card.detail).toBe('截止今天｜待收 3｜完成 20/23')
    }

    await expectStyle(page, CARD, {
      'background-color': taskFace, 'border-top-color': 'var(--ppt-v4-line)', 'border-top-width': '1px', 'border-top-style': 'solid',
      'border-top-left-radius': 'var(--ppt-r-2)', 'box-shadow': 'inset 4px 0 0 var(--ppt-task-type-blue), var(--ppt-v4-sh-card)',
      'padding-top': '6px', 'padding-left': '6px', 'margin-top': '8px', 'column-gap': '6px',
    }, '卡片')
    const button = { 'border-top-color': 'var(--ppt-button-edge)', 'border-top-width': '1px', 'border-top-left-radius': '9px', 'box-shadow': '0 4px 0 var(--ppt-button-base)', 'background-color': 'var(--ppt-card)' }
    await expectStyle(page, `${CARD} .ppt-today-card__body`, { ...button, 'background-color': taskFace, 'padding-top': '4px', 'padding-left': '8px', 'row-gap': '2px', 'line-height': '16.8px' }, '主體')
    await expectStyle(page, `${CARD} .ppt-today-card__more`, { ...button, 'padding-left': '8px', 'padding-right': '8px' }, '更多')
    await expectStyle(page, `${CARD} .ppt-today-card__name`, { 'font-size': '14px', 'font-weight': '700', color: 'var(--ppt-text)' }, '作業名')
    await expectStyle(page, `${CARD} .ppt-today-card__detail`, { 'font-size': '12px', 'font-weight': '400', color: 'var(--ppt-text-2-wood)' }, '第二行')

    const geometry = await page.locator(CARD).first().evaluate(card => {
      const outer = card.getBoundingClientRect()
      const body = card.querySelector('.ppt-today-card__body').getBoundingClientRect()
      const more = card.querySelector('.ppt-today-card__more').getBoundingClientRect()
      return { bodyOffset: body.left - outer.left, gap: more.left - body.right, moreWidth: more.width, moreHeight: more.height, bodyHeight: body.height }
    })
    expect(geometry.bodyOffset, '主體從卡內 7 像素開始（窄條在 1 到 5）').toBeCloseTo(7, 1)
    expect(geometry.gap).toBeCloseTo(6, 1)
    expect(geometry.moreWidth).toBeGreaterThanOrEqual(44)
    expect(geometry.moreHeight).toBeGreaterThanOrEqual(44)
    expect(geometry.bodyHeight).toBeGreaterThanOrEqual(44)

    await page.evaluate(id => window.__pptTest.today.pendTaskUpdate({ taskId: id, changes: { title: '國語習作' } }), seeded.tasks[1].key.task_id)
    await expect(page.locator(`${CARD} .ppt-today-card__queued`)).toHaveCount(1)
    const heights = await page.locator(CARD).evaluateAll(list => list.map(card => card.getBoundingClientRect().height))
    expect(heights[1], '帶待送標記的卡').toBeCloseTo(heights[0], 1)
    expect(pageErrors).toEqual([])
  })
}

for (const width of [1440, 1180, 1024, 820, 390]) {
  test(`標題列（寬度 ${width}）：左邊 20×20 立體小圖加「今日任務」、右邊 44 見方的投影模式鈕，一列、高至少 44；外觀是指定變數的值`, async ({ page }) => {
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
    expect(title.height).toBeGreaterThanOrEqual(44)
    expect(button).toMatchObject({ width: 44, height: 44 })
    for (const rect of [headingBox, button]) {
      expect(rect.top, '同一列').toBeGreaterThanOrEqual(title.top)
      expect(rect.bottom, '同一列').toBeLessThanOrEqual(title.bottom)
    }
    expect(headingBox.left).toBeCloseTo(column.left, 1)
    expect(button.right).toBeCloseTo(column.right, 1)
    expect(button.left).toBeGreaterThan(headingBox.right)
    await expectStyle(page, '.ppt-today__title', { 'min-height': '44px', 'justify-content': 'space-between', 'column-gap': '8px' }, '標題列')
    await expectStyle(page, '.ppt-today__heading', { 'font-size': '20px', 'font-weight': '700', color: 'var(--ppt-text)', 'column-gap': '6px' }, '今日任務')
    await expectStyle(page, '.ppt-today__projection', {
      'background-color': 'var(--ppt-card)', 'border-top-color': 'var(--ppt-button-edge)', 'border-top-width': '1px',
      'border-top-left-radius': '9px', 'box-shadow': '0 4px 0 var(--ppt-button-base)',
    }, '投影模式鈕')
    await projection.hover()
    await expectStyle(page, '.ppt-today__projection', { 'background-color': 'var(--ppt-ocean-tint)' }, '滑過的投影模式鈕')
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
