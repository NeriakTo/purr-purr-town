import process from 'node:process'
import { expect, test } from '@playwright/test'

const palette = [
  ['作業', [122, 184, 211]], ['攜帶物品', [255, 246, 204]], ['通知單', [255, 173, 173]],
  ['訂正', [180, 222, 195]], ['考試', [240, 233, 248]], ['回條', [203, 230, 224]],
  ['測試01', [185, 200, 210]], ['測試02', [232, 154, 76]],
]
const title = index => `測試${String(index + 1).padStart(2, '0')}`
const card = (page, index) => page.locator('.ppt-today-card').filter({ has: page.getByText(title(index), { exact: true }) })
const body = (page, index) => card(page, index).locator('.ppt-today-card__body')
const white = [255, 255, 255]

test.use({ timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

async function enter(page, width, types) {
  const web = new URL(`http://127.0.0.1:${process.env.PPT_E2E_WEB_PORT}`)
  const backend = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(web.hostname).toBe('127.0.0.1')
  expect(backend.hostname).toBe('127.0.0.1')
  await page.setViewportSize({ width, height: width === 390 ? 844 : 820 })
  await page.clock.setFixedTime(new Date('2026-12-01T04:00:00Z'))
  await page.goto(web.origin)
  await page.waitForFunction(() => Boolean(window.__pptTest?.workPage))
  const taskIds = await page.evaluate(async ({ types, titles }) => {
    const { demoClass, workPage, board, shell } = window.__pptTest
    await demoClass.enter()
    const { tasks } = await workPage.seedTodayTasks(titles.map(title => ({ title })))
    await board.loadConfirmed({ rows: tasks.map((task, index) => ({
      ...task, rev: 2, value: { ...task.value, task_type: types[index] },
    })) })
    shell.navigate('work')
    return tasks.map(task => task.key.task_id)
  }, { types, titles: types.map((_, index) => title(index)) })
  await expect(page.locator('.ppt-today-card')).toHaveCount(types.length)
  return taskIds
}

async function colors(card) {
  return card.evaluate(element => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const rgba = color => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      return Array.from(ctx.getImageData(0, 0, 1, 1).data)
    }
    const css = selector => getComputedStyle(element.querySelector(selector))
    const background = rgba(getComputedStyle(element).backgroundColor)
    const face = rgba(css('.ppt-today-card__body').backgroundColor)
    const queued = element.querySelector('.ppt-today-card__queued')
    return {
      card: background.slice(0, 3),
      body: (face[3] === 0 ? background : face).slice(0, 3),
      more: element.querySelector('.ppt-today-card__more') && rgba(css('.ppt-today-card__more').backgroundColor).slice(0, 3),
      name: rgba(css('.ppt-today-card__name').color).slice(0, 3),
      detail: rgba(css('.ppt-today-card__detail').color).slice(0, 3),
      queued: queued && {
        ink: rgba(getComputedStyle(queued).color).slice(0, 3),
        face: rgba(getComputedStyle(queued).backgroundColor).slice(0, 3),
      },
    }
  })
}

function contrast(a, b) {
  const luminance = rgb => rgb.reduce((sum, channel, index) => {
    const srgb = channel / 255
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
    return sum + linear * [0.2126, 0.7152, 0.0722][index]
  }, 0)
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}

test('今日任務卡依類型上淡底，保留白色更多鈕、窄條與可讀文字', async ({ page }, testInfo) => {
  await enter(page, 1180, palette.map(([type]) => type))
  const backgrounds = new Set()
  const measurements = []
  for (const [index, [type, tone]] of palette.entries()) {
    const task = card(page, index)
    const value = await colors(task)
    expect(value.card, type).not.toEqual(white)
    expect(value.body, type).toEqual(value.card)
    expect(value.more, type).toEqual(white)
    await expect(task).toHaveCSS('box-shadow', new RegExp(`^rgb\\(${tone.join(', ')}\\) 4px 0px 0px 0px inset,`))
    const name = contrast(value.name, value.body)
    const detail = contrast(value.detail, value.body)
    expect(name, `${type} 作業名`).toBeGreaterThanOrEqual(4.5)
    expect(detail, `${type} 第二行`).toBeGreaterThanOrEqual(4.5)
    backgrounds.add(value.card.join(','))
    measurements.push({ type, rgb: value.card, name, detail })
  }
  expect(backgrounds.size).toBe(palette.length)
  await testInfo.attach('淡底色與文字對比', {
    body: JSON.stringify(measurements), contentType: 'application/json',
  })
})

test('已點收與待送仍可讀，作廢卡保留白底', async ({ page, context }) => {
  const [firstId, secondId, thirdId] = await enter(page, 1180, ['作業', '攜帶物品', '通知單'])
  await context.setOffline(true)
  await body(page, 0).click()
  await page.locator('[data-checkin-student] .ppt-checkin-card__mark').first().click()
  const leave = page.getByRole('button', { name: '離開', exact: true })
  await leave.click()
  await page.evaluate(taskId => window.__pptTest.today.setTaskFields({ taskId, changes: { voided: true } }), firstId)
  await expect(body(page, 0)).toContainText('已作廢｜草稿只能捨棄')
  const voided = await colors(card(page, 0))
  expect(voided.card).toEqual(white)
  expect(voided.body).toEqual(white)

  await body(page, 1).click()
  await page.getByRole('button', { name: '完成點收', exact: true }).click()
  await expect(body(page, 1)).toContainText('已點收')
  const checked = await colors(card(page, 1))
  expect(checked.card).not.toEqual(white)
  expect(contrast(checked.detail, checked.body)).toBeGreaterThanOrEqual(4.5)

  await page.evaluate(taskId => window.__pptTest.today.pendTaskUpdate({
    taskId, changes: { page_text: '第 1 頁' },
  }), thirdId)
  const pendingCard = page.locator(`.ppt-today-card[data-ppt-task="${thirdId}"]`)
  await expect(pendingCard.getByTitle('待送')).toBeVisible()
  const pending = await colors(pendingCard)
  expect(contrast(pending.queued.ink, pending.queued.face)).toBeGreaterThanOrEqual(4.5)
  expect(contrast(pending.queued.ink, pending.body)).toBeGreaterThanOrEqual(4.5)
})

test('淡底主體保有滑過、按下、鍵盤聚焦及忙碌的視覺回饋', async ({ page }) => {
  await enter(page, 1180, ['作業'])
  const button = body(page, 0)
  const background = await button.evaluate(element => getComputedStyle(element).backgroundColor)
  const border = await button.evaluate(element => getComputedStyle(element).borderTopColor)
  await button.hover()
  await expect(button).not.toHaveCSS('border-top-color', border)
  await page.mouse.down()
  await expect(button).toHaveCSS('translate', '0px 4px')
  await page.mouse.move(0, 0)
  await page.mouse.up()
  await page.getByRole('button', { name: '發布新任務' }).focus()
  await page.keyboard.press('Tab')
  await expect(button).toBeFocused()
  await expect(button).toHaveCSS('outline-style', 'solid')
  await expect(button).toHaveCSS('outline-width', '2px')
  await expect(button).toHaveCSS('background-color', background)

  // 忙碌屬性由點收的非同步讀取切換，直接設在真正按鈕上以穩定檢查樣式。
  await button.evaluate(element => element.setAttribute('aria-busy', 'true'))
  await expect(button).toHaveCSS('cursor', 'progress')
  await expect(button).toHaveCSS('border-top-style', 'dashed')
})

for (const width of [1180, 390]) {
  test(`${width} 寬的今日任務同時顯示三種類型的淡底卡`, async ({ page }) => {
    await enter(page, width, palette.slice(0, 3).map(([type]) => type))
    if (width === 390) {
      await page.locator('.ppt-today__title').evaluate(header => {
        header.scrollIntoView()
        window.scrollBy(0, -12)
      })
    }
    const backgrounds = []
    for (let index = 0; index < 3; index++) {
      await expect(body(page, index)).toBeInViewport()
      backgrounds.push((await colors(card(page, index))).card.join(','))
    }
    expect(new Set(backgrounds).size).toBe(3)
    const directory = process.env.PPT_TODAY_TINT_SHOT_DIR
    if (directory) {
      await page.screenshot({ path: `${directory}/today-${width}.png`, animations: 'disabled' })
      if (width === 1180) {
        await page.addStyleTag({ content: 'html { filter: grayscale(1); }' })
        await page.screenshot({ path: `${directory}/today-1180-grayscale.png`, animations: 'disabled' })
      }
    }
  })
}
