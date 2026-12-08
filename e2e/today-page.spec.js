import { seedDeliveryIssue } from './delivery-fixture.js'
import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'

// 今日任務放進工作畫面之後的整頁檢查：可點範圍與字、水平捲動、動態。
// 都等任務卡出現後才量（今天 3 份作業，其中一份帶待送標記）；平常、表單展開、更多選單開著各量一次。
const READY = '.ppt-app[data-app-status="ready"]'
const COL = '.ppt-work-page > [data-ppt-work-col="2"]'
const CARD = '.ppt-today-card'

async function openWorkPage(page, { width = 1180, height = 900 } = {}) {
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

async function seedThree(page) {
  await page.evaluate(async () => {
    const { workPage, today } = window.__pptTest
    const counts = { on_time: 18, late: 1, makeup: 1, leave: 1, exempt: 1 }
    const result = await workPage.seedTodayTasks([{ counts, title: '數學習作' }, { counts, title: '國語習作' }, { counts, title: '社會習作' }])
    await today.setTaskFields({ taskId: result.tasks[0].key.task_id, changes: { page_text: 'p.12' } })
    await today.pendTaskUpdate({ taskId: result.tasks[1].key.task_id, changes: { title: '國語習作' } })
  })
  await expect(page.locator(CARD)).toHaveCount(3)
  await expect(page.locator('.ppt-today-card__queued')).toHaveCount(1)
}

// 平常、表單展開、更多選單開著（表單收起）三種樣子。
const STATES = [
  ['平常', async () => {}],
  ['表單展開', async page => {
    await page.locator('.ppt-today__publish').click()
    await expect(page.locator('.ppt-today-form')).toHaveCount(1)
  }],
  ['更多選單開著', async page => {
    await page.locator('.ppt-today-form').getByRole('button', { name: '取消', exact: true }).click()
    await page.locator('.ppt-today-card__more').last().click()
    await expect(page.locator('[role="menu"]')).toHaveCount(1)
  }],
]

const smallClickables = page => page.locator(COL).locator('button, a[href], input, select, label, [tabindex]:not([tabindex="-1"]), [role="menuitem"]').evaluateAll(undersizedControls)

const smallTexts = page => page.locator(COL).evaluate(root => {
  const small = []
  let checked = 0
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (!node.textContent.trim() || !node.parentElement.getClientRects().length) continue
    checked++
    const size = parseFloat(getComputedStyle(node.parentElement).fontSize)
    if (size < 12) small.push(`${node.textContent.trim()}：${size}px`)
  }
  return { checked, small }
})

const horizontalOverflow = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

for (const width of [1440, 1180, 1024, 820, 390]) {
  test(`尺寸與字（寬度 ${width}）：第二欄每個可點元件不小於 44 見方、字不小於 12 像素（平常、表單展開、選單開著）；整頁沒有水平捲動（有橫幅、有視窗開著時也一樣）`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width })
    await seedThree(page)
    for (const [name, enter] of STATES) {
      await enter(page)
      expect(await smallClickables(page), name).toEqual([])
      const text = await smallTexts(page)
      expect(text.checked, name).toBeGreaterThan(8)
      expect(text.small, name).toEqual([])
      expect(await horizontalOverflow(page), name).toBeLessThanOrEqual(0)
    }
    await page.keyboard.press('Escape')
    await seedDeliveryIssue(page)
    await expect(page.locator('[data-banner="issue"]')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await page.locator('.ppt-today__projection').click()
    await expect(page.locator('[role="dialog"]')).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    expect(pageErrors).toEqual([])
  })
}

test('動態：第二欄所有元件平常就沒有轉場與動畫，減少動態時也都是 0；卡片與鈕滑過時沒有放大之類的動態', async ({ page }) => {
  await openWorkPage(page)
  await seedThree(page)
  await page.locator('.ppt-today__publish').click()
  await page.locator('.ppt-today-card__more').first().click()
  await expect(page.locator('[role="menu"]')).toHaveCount(1)
  const movement = reduced => page.locator(COL).evaluate((root, reduced) => [root, ...root.querySelectorAll('*')].map(element => {
    const style = getComputedStyle(element)
    const animations = style.animationDuration.split(',').map(parseFloat)
    const transitions = style.transitionDuration.split(',').map(parseFloat)
    const expected = !reduced && element.matches('.ppt-look-btn')
      ? { properties: 'background-color, border-color', transitions: [0.12, 0.12] }
      : { properties: null, transitions: transitions.map(() => 0) }
    return { animations, transitions, properties: style.transitionProperty, expected }
  }), reduced)
  const assertMotion = async reduced => {
    const elements = await movement(reduced)
    for (const { animations, transitions, properties, expected } of elements) {
      expect(animations).toEqual(animations.map(() => 0))
      expect(transitions).toEqual(expected.transitions)
      if (expected.properties) expect(properties).toBe(expected.properties)
    }
    return elements
  }
  await assertMotion(false)
  const transforms = () => page.locator(COL).evaluate(root => [...root.querySelectorAll('.ppt-today-card, .ppt-today-card__body, .ppt-today-card__more, .ppt-today__publish, .ppt-today__projection')]
    .map(element => getComputedStyle(element).transform))
  await page.keyboard.press('Escape')
  await page.locator('.ppt-today-card__body').first().hover()
  expect(new Set(await transforms())).toEqual(new Set(['none']))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.ppt-today-card__more').first().click()
  await expect(page.locator('[role="menu"]')).toHaveCount(1)
  const all = await assertMotion(true)
  expect(all.flatMap(({ animations, transitions }) => [...animations, ...transitions]).length).toBeGreaterThan(100)
})
