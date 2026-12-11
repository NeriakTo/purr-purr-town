import process from 'node:process'
import { expect, test } from '@playwright/test'
import { controlHitArea } from './appearance-hit-area.js'
import { buildPlaza } from '../src/revamp/plaza/plaza-model.js'
import { DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { buildTodayTasks } from '../src/revamp/today/today-model.js'
import { completionRate, ratePercent, rateRowsOf } from '../src/revamp/work/completion-rate.js'
import { skipDefaultDemoTasks } from './demo-fixture.js'

const fixedTime = new Date('2026-11-15T09:00:00+08:00')
const column = '[data-ppt-work-col="1"]'
const toggleName = /^(展開|收起)月曆$/
const toggle = page => page.getByRole('button', { name: toggleName })
const calendar = page => page.getByRole('dialog', { name: '月曆' })

async function enter(page, { width = 1180, height = 820, time = fixedTime, running = false } = {}) {
  await page.setViewportSize({ width, height })
  if (running) await page.clock.install({ time })
  else await page.clock.setFixedTime(time)
  await page.goto('./?demo=1')
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
}

test.use({ timezoneId: 'Asia/Taipei' })

for (const width of [1440, 1180, 1024, 820, 390]) {
  test(`${width} 寬的第一欄可展開與收起，日期與標題位於欄框首段`, async ({ page }) => {
    await enter(page, { width, height: width === 1440 ? 900 : 820 })
    const first = page.locator(column).locator(':scope > :first-child')
    await expect(first.getByRole('heading', { name: '村莊日誌' })).toBeVisible({ timeout: 2000 })
    await expect(first.locator('time')).toHaveText('11/15（日）')
    await expect(first.getByText('今天', { exact: true })).toBeVisible()
    await expect(first.locator(':scope > *')).toHaveCount(2)
    await expect(first.locator('.ppt-journal__title > *')).toHaveCount(2)
    await expect(dateRow(page).locator(':scope > *')).toHaveCount(2)
    await expect(first.locator('img')).toHaveCSS('width', '20px')
    await expect(first.locator('img')).toHaveCSS('height', '20px')
    await checkStyle(first.locator('.ppt-journal__title'), { 'min-height': '32px', gap: '8px', 'margin-bottom': '14px' })
    await checkStyle(first.getByRole('heading'), { 'font-size': width < 1280 ? '17px' : '18px', 'font-weight': '700', color: 'var(--ppt-look-text)', gap: '8px' })
    await checkStyle(toggle(page), {
      width: '32px', height: '32px', 'border-top-width': '0px',
      'border-radius': '8px', 'background-color': 'transparent', 'box-shadow': 'none',
    })
    await checkStyle(dateRow(page), { display: 'flex', gap: '8px' })
    await checkStyle(dateRow(page).locator('time'), { 'font-size': '16px', 'font-weight': '700', color: 'var(--ppt-look-text)' })
    await checkStyle(dateRow(page).getByText('今天', { exact: true }), {
      height: '22px', 'font-size': '13px', 'font-weight': '600', color: 'var(--ppt-look-mint-deep)', 'border-radius': '6px',
      'background-color': 'var(--ppt-look-mint-tint)', 'line-height': '18px', 'padding-left': '8px', 'padding-right': '8px',
    })
    expect(await first.evaluate(element => element.closest(".ppt-work-scroll"))).toBeNull()
    await expect(page.locator(`${column} .ppt-board .ppt-work-scroll`)).toHaveCount(1)
    await expect(calendar(page)).toHaveCount(0)
    await toggle(page).click()
    await expect(calendar(page)).toBeVisible()
    expect(await calendar(page).evaluate(element => element.closest(".ppt-work-scroll"))).toBeNull()
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle(page).locator('svg')).toHaveCSS('transform', 'matrix(-1, 0, 0, -1, 0, 0)')
    await toggle(page).click()
    await expect(calendar(page)).toHaveCount(0)
  })
}

const dateRow = page => page.locator('.ppt-journal__date')
const monthRow = page => page.locator('.ppt-journal__month')
const day = (page, date) => calendar(page).locator(`button[data-date="${date}"]`)
const mark = (page, date) => day(page, date).locator('.ppt-journal__day-mark')
const backName = { name: '回到今天', exact: true }
const sync = page => page.locator('[data-sync-kind]')

async function readSync(page) {
  const indicator = await sync(page).evaluateAll(markers => markers.map(marker => [marker.textContent, marker.dataset.syncKind]))
  const queued = await page.evaluate(() => new Promise((resolve, reject) => {
    const opening = indexedDB.open('ppt-revamp')
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => {
      const db = opening.result
      const tx = db.transaction('queuedOps', 'readonly')
      const count = tx.objectStore('queuedOps').count()
      tx.oncomplete = () => { db.close(); resolve(count.result) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }))
  return { indicator, queued }
}

async function checkStyle(locator, expected) {
  const properties = await locator.evaluate((element, values) => {
    const probe = document.createElement('span')
    probe.hidden = true
    probe.style.borderStyle = 'solid'
    probe.style.outlineStyle = 'solid'
    element.parentElement.append(probe)
    const style = getComputedStyle(element)
    const result = {}
    for (const [property, value] of Object.entries(values)) {
      probe.style.setProperty(property, value)
      result[property] = [style.getPropertyValue(property), getComputedStyle(probe).getPropertyValue(property)]
    }
    probe.remove()
    return result
  }, expected)
  for (const [property, [actual, value]] of Object.entries(properties)) expect(actual, property).toBe(value)
}

async function checkDay(page, { viewed = '11/15（日）', month = null, selected = '11 月 15 日' } = {}) {
  const other = viewed !== '11/15（日）'
  await expect(dateRow(page).locator('time')).toHaveText(viewed)
  await expect(dateRow(page).getByText('今天', { exact: true })).toHaveCount(other ? 0 : 1)
  await expect(dateRow(page).getByRole('button', backName)).toHaveCount(other ? 1 : 0)
  if (month === null) {
    await expect(calendar(page)).toHaveCount(0)
    return
  }
  await expect(calendar(page)).toBeVisible()
  await expect(monthRow(page).locator('span')).toHaveText(month)
  await expect(monthRow(page).getByRole('button', backName)).toHaveCount(other ? 1 : 0)
  const pressed = calendar(page).getByRole('button', { pressed: true })
  if (selected === null) await expect(pressed).toHaveCount(0)
  else await expect(pressed).toHaveAccessibleName(selected)
}

const november = '2026 年 11 月'
const viewed = '11/18（三）'
const selected = '11 月 18 日'

for (const [width, height] of [[1180, 820], [1440, 900]]) {
  test(`${width} 寬選日與回到今天保留月曆，手動關閉後還焦，本機待送不變`, async ({ page }) => {
    await enter(page, { width, height })
    const before = await readSync(page)
    const check = async state => {
      await checkDay(page, state)
      expect(await readSync(page)).toEqual(before)
    }
    await check()
    await toggle(page).click()
    await check({ month: november })
    await day(page, '2026-11-18').click()
    await check({ viewed, month: november, selected })
    await calendar(page).getByRole('button', { name: '下個月' }).click()
    await check({ viewed, month: '2026 年 12 月', selected: null })
    await calendar(page).getByRole('button', { name: '上個月' }).click()
    await check({ viewed, month: november, selected })
    const blank = await page.locator('.ppt-plaza__title').evaluate(element => {
      const { x, y, height } = element.getBoundingClientRect()
      const point = { x: x + 5, y: y + height - 1 }
      return element.contains(document.elementFromPoint(point.x, point.y)) && !document.elementFromPoint(point.x, point.y).closest('button') ? point : null
    })
    expect(blank).not.toBeNull()
    await page.evaluate(() => {
      document.addEventListener('click', () => {
        window.focusAtCalendarOutsideClick = document.activeElement
      }, { capture: true, once: true })
    })
    await page.mouse.click(blank.x, blank.y)
    await check({ viewed })
    // 主控 R2-5 裁定：點浮層外的空白會保留瀏覽器的離焦結果。
    await expect(toggle(page)).not.toBeFocused()
    expect(await page.evaluate(() => document.activeElement === window.focusAtCalendarOutsideClick)).toBe(true)
    await toggle(page).click()
    await day(page, '2026-11-18').press('Escape')
    await check({ viewed })
    await expect(toggle(page)).toBeFocused()
    await toggle(page).click()
    await monthRow(page).getByRole('button', backName).click()
    await check({ month: november })
    await expect(day(page, '2026-11-15')).toBeFocused()
    await toggle(page).click()
    await check()
    await expect(toggle(page)).toBeFocused()

    for (const key of ['Enter', 'Space']) {
      await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false')
      await expect(toggle(page)).toHaveAttribute('title', '展開月曆')
      await toggle(page).press(key)
      await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
      await expect(toggle(page)).toHaveAttribute('title', '收起月曆')
      await check({ month: november })
      await toggle(page).press(key)
      await check()
    }
  })

  test(`${width} 寬的浮層貼齊欄框與日期列，疊在第二欄上，三個定位點不移動`, async ({ page }) => {
    await enter(page, { width, height })
    await page.locator(column).evaluate(element => {
      const standIn = document.createElement('div')
      standIn.dataset.boardProbe = ''
      standIn.style.height = '40px'
      element.append(standIn)
    })
    const anchors = () => page.evaluate(() => ['[data-board-probe]', '.ppt-today__title', '.ppt-plaza-card']
      .map(selector => document.querySelector(selector).getBoundingClientRect().toJSON()))
    const before = await anchors()
    await toggle(page).click()
    expect(await anchors()).toEqual(before)

    const popup = await calendar(page).boundingBox()
    const left = await page.locator(column).boundingBox()
    const date = await dateRow(page).boundingBox()
    const second = await page.locator('[data-ppt-work-col="2"]').boundingBox()
    expect(popup.width).toBe(340)
    expect(Math.abs(popup.x - left.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(popup.y - (date.y + date.height))).toBeLessThanOrEqual(1)
    expect(popup.x + popup.width).toBeGreaterThan(second.x)
    expect(await calendar(page).evaluate(element => {
      const { top, bottom, left, right } = element.getBoundingClientRect()
      if (top < 0 || bottom > document.documentElement.clientHeight || left < 0 || right > document.documentElement.clientWidth) return false
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflow !== 'visible' || parent.classList.contains('ppt-work-scroll')) return false
      }
      return true
    })).toBe(true)
    expect(await day(page, '2026-11-07').evaluate(element => {
      const box = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(box.x + 22, box.y + 22))
    })).toBe(true)
    await checkStyle(calendar(page), {
      'border-top-width': '1px', 'border-top-color': 'var(--ppt-look-line)', 'border-radius': '14px',
      'background-color': 'var(--ppt-look-card)', 'box-shadow': 'var(--ppt-look-shadow-3)',
      'padding-top': '12px', 'padding-left': '12px', 'padding-bottom': '12px',
    })

    await day(page, '2026-11-18').click()
    expect(await anchors()).toEqual(before)
    await expect(calendar(page)).toBeVisible()
    await toggle(page).click()
    expect(await anchors()).toEqual(before)
    await toggle(page).click()
    const reopened = await calendar(page).boundingBox()
    for (let i = 0; i < 3; i++) await monthRow(page).getByRole('button', { name: '上個月' }).click()
    await expect(monthRow(page)).toContainText('2026 年 8 月')
    expect((await calendar(page).boundingBox()).height - reopened.height).toBe(45)
  })
}

test('月曆依星期、週末、鄰月、今天與選取分別畫日期格', async ({ page }) => {
  await enter(page)
  await toggle(page).click()
  await expect(monthRow(page).getByRole('button')).toHaveCount(2)
  await expect(calendar(page).locator('.ppt-journal__grid > span')).toHaveText([...'日一二三四五六'])
  await expect(calendar(page).locator('[data-date]')).toHaveCount(35)
  await page.mouse.move(1, 1)
  const circle = { width: '28px', height: '28px', 'border-radius': '50%', 'border-top-width': '0px' }
  await checkStyle(mark(page, '2026-11-02'), { ...circle, 'background-color': 'transparent', 'box-shadow': 'none' })
  await day(page, '2026-11-02').hover()
  await checkStyle(mark(page, '2026-11-02'), { 'background-color': 'var(--ppt-look-gray-tint)' })
  await page.mouse.move(1, 1)
  expect(await day(page, '2026-11-02').evaluate(element => getComputedStyle(element).fontFamily)).toBe(
    await calendar(page).evaluate(element => getComputedStyle(element).fontFamily),
  )
  await checkStyle(mark(page, '2026-11-01'), { ...circle, 'background-color': 'transparent', color: 'var(--ppt-look-pink-deep)', 'box-shadow': 'none' })
  await checkStyle(mark(page, '2026-11-15'), { ...circle, 'background-color': 'var(--ppt-look-mint-deep)', color: 'var(--ppt-look-card)', 'font-weight': '700', 'box-shadow': 'var(--ppt-look-select-halo)' })
  await checkStyle(mark(page, '2026-12-01'), { ...circle, color: 'var(--ppt-look-text-3)', 'box-shadow': 'none' })
  await checkStyle(mark(page, '2026-12-05'), { color: 'var(--ppt-look-text-3)', 'background-color': 'transparent' })
  await day(page, '2026-11-18').click()
  await checkDay(page, { viewed, month: november, selected })
  await day(page, '2026-11-18').blur()
  await page.mouse.move(1, 1)
  await checkStyle(mark(page, '2026-11-18'), { 'background-color': 'transparent', 'box-shadow': 'var(--ppt-look-select-halo)' })
  await toggle(page).click()
  await checkDay(page, { viewed })
  await toggle(page).click()
  await checkDay(page, { viewed, month: november, selected })
  await day(page, '2026-12-01').click()
  await checkDay(page, { viewed: '12/1（二）', month: '2026 年 12 月', selected: '12 月 1 日' })
  await dateRow(page).getByRole('button', backName).click()
  await checkDay(page)
})

test('鍵盤順序經過月曆再到第二欄，三個會消失或換月的入口把焦點放回可操作處', async ({ page }) => {
  await enter(page, { width: 1920, height: 1080 })
  const projection = page.getByRole('button', { name: '投影模式', exact: true })
  await page.locator('header button').first().focus()
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab')
    if (await toggle(page).evaluate(element => element === document.activeElement)) break
  }
  await expect(toggle(page)).toBeFocused()
  const buttonStyle = { 'box-shadow': '0 0 0 3px rgba(47,125,82,.28)' }
  await checkStyle(toggle(page), buttonStyle)
  const boardGear = page.getByRole('button', { name: '編輯村莊布告欄', exact: true })
  const dutyPick = page.getByRole('button', { name: '從現有選擇', exact: true })
  await page.keyboard.press('Tab')
  await expect(boardGear).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dutyPick).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(projection).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(dutyPick).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(boardGear).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Space')
  const controls = calendar(page).getByRole('button')
  for (const control of await controls.all()) {
    await page.keyboard.press('Tab')
    await expect(control).toBeFocused()
  }
  await page.keyboard.press('Tab')
  await expect(boardGear).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dutyPick).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(projection).toBeFocused()

  await day(page, '2026-11-18').press('Enter')
  await expect(day(page, '2026-11-18')).toBeFocused()
  await checkStyle(mark(page, '2026-11-18'), buttonStyle)
  const monthBack = monthRow(page).getByRole('button', backName)
  const dateBack = dateRow(page).getByRole('button', backName)
  await monthBack.focus()
  await checkStyle(monthBack, buttonStyle)
  await page.keyboard.press('Enter')
  await expect(day(page, '2026-11-15')).toBeFocused()
  await checkStyle(mark(page, '2026-11-15'), buttonStyle)
  await day(page, '2026-12-01').press('Space')
  await expect(day(page, '2026-12-01')).toBeFocused()
  await expect(day(page, '2026-12-01')).toHaveAttribute('aria-pressed', 'true')
  await expect(monthRow(page)).toContainText('2026 年 12 月')
  await dateBack.focus()
  await checkStyle(dateBack, buttonStyle)
  await page.keyboard.press('Enter')
  await expect(toggle(page)).toBeFocused()
  await expect(calendar(page)).toBeVisible()
})

test('1440 浮層月曆外點更多功能保留焦點與選單的 Escape 操作', async ({ page }) => {
  await enter(page, { width: 1440, height: 900 })
  const more = page.getByRole('button', { name: '更多功能', exact: true })
  await toggle(page).click()
  await expect(calendar(page)).toHaveCSS('position', 'absolute')
  await more.click()
  await expect(calendar(page)).toHaveCount(0)
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await expect(more).toBeFocused()
  if (process.env.PPT_P4_SCREENSHOTS) {
    await page.screenshot({ path: process.env.PPT_P4_SCREENSHOTS + '/班級總覽-1440-更多功能.png' })
  }
  await page.keyboard.press('Escape')
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await expect(more).toBeFocused()
})

test('1920 欄內月曆在發布新任務上按 Escape 時關閉且保留焦點', async ({ page }) => {
  await enter(page, { width: 1920, height: 1080 })
  const publish = page.getByRole('button', { name: '發布新任務', exact: true })
  await toggle(page).click()
  await expect(calendar(page)).toBeVisible()
  await publish.focus()
  await page.keyboard.press('Escape')
  await expect(calendar(page)).toHaveCount(0)
  await expect(publish).toBeFocused()
})

test('1920 更多功能先消化 Escape，欄內月曆保持展開', async ({ page }) => {
  await enter(page, { width: 1920, height: 1080 })
  const more = page.getByRole('button', { name: '更多功能', exact: true })
  await toggle(page).click()
  await expect(calendar(page)).toBeVisible()
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await page.evaluate(() => document.addEventListener('keydown', event => {
    window.__pptMenuEscape = event
  }, { capture: true, once: true }))
  await page.keyboard.press('Escape')
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await expect(calendar(page)).toBeVisible()
  await expect(more).toBeFocused()
  expect(await page.evaluate(() => window.__pptMenuEscape.defaultPrevented)).toBe(true)
})

const todayKey = '2026-11-15'
const otherKey = '2026-11-18'
const dates = [todayKey, otherKey]
const seedTasks = [
  { title: '測試作業一', counts: { on_time: 23, missing: 1 } },
  { title: '測試作業二', counts: { on_time: 23, late: 1, leave: 1 } },
  { title: '測試作業三', dueOn: otherKey, counts: { on_time: 8, late: 2, leave: 1 } },
  { title: '測試作業四', dueOn: '2026-11-14', counts: { on_time: 24 } },
]

async function checkViewedData(page, check, whenOther) {
  await skipDefaultDemoTasks(page)
  await enter(page)
  const seeded = await page.evaluate(tasks => window.__pptTest.workPage.seedTodayTasks(tasks), seedTasks)
  const rows = [...DEMO_ROWS, ...seeded.tasks, ...seeded.submissions]
  const before = await readSync(page)
  await page.evaluate(() => { window.journalStayedOnPage = true })
  for (const date of [...dates, todayKey]) {
    if (date === otherKey) {
      await toggle(page).click()
      await day(page, date).click()
    } else if (await dateRow(page).getByRole('button', backName).isVisible()) {
      const back = await calendar(page).isVisible() ? monthRow(page) : dateRow(page)
      await back.getByRole('button', backName).click()
    }
    await check({ rows, date, today: todayKey })
    if (date === otherKey && whenOther) await whenOther()
    expect(await readSync(page)).toEqual(before)
  }
  expect(await page.evaluate(() => window.journalStayedOnPage)).toBe(true)
}

test('所看日期切換今日任務卡與第二行，發布表單仍用裝置的明天', async ({ page }) => {
  await checkViewedData(page, async args => {
    const { cards } = buildTodayTasks(args)
    await expect(page.getByRole('heading', { name: '今日任務', exact: true })).toBeVisible()
    await expect(page.locator('.ppt-today-card__name')).toHaveText(cards.map(card => card.title))
    await expect(page.locator('.ppt-today-card__detail')).toHaveText(cards.map(card => card.detail.replaceAll('｜', ' ')))
    const buttons = await page.locator('.ppt-today-card__body').all()
    for (const [index, button] of buttons.entries()) await expect(button).toHaveAccessibleName(cards[index].label)
    if (args.date === otherKey) {
      expect(cards.map(card => card.detail)).toEqual(['截止 11/18｜待收 14｜完成 10/24'])
      await page.getByRole('button', { name: '發布新任務', exact: true }).click()
      await expect(page.getByLabel('截止日', { exact: true })).toHaveValue('2026-11-16')
      await expect(page.getByText('今日發布，可調整截止日期', { exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: '取消', exact: true }).click()
    } else {
      expect(cards.map(card => card.detail)).toEqual(['截止今天｜待收 1｜完成 23/25', '截止今天｜待收 0｜完成 24/24'])
    }
  })
})

test('所看日期切換村民廣場五格、小隊達成率與完成數，欠交照裝置日期', async ({ page }) => {
  const villager = seat => page.locator(`[data-ppt-student="${studentIdOf(seat)}"]`)
  const overdue = seat => villager(seat).getByTitle('欠交', { exact: true })
  await checkViewedData(page, async args => {
    const plaza = buildPlaza(args)
    const tiles = page.locator('[data-ppt-count]')
    await expect(tiles).toHaveCount(5)
    await expect.poll(() => tiles.evaluateAll(items => Object.fromEntries(items.map(item => [
      item.dataset.pptCount, Number(item.querySelector('.ppt-plaza-tile__number').textContent),
    ])))).toEqual(plaza.counts)
    for (const squad of plaza.squads) {
      await expect(page.locator(`[data-ppt-squad="${squad.code}"] .ppt-plaza-squad__pct`)).toHaveText(`${squad.percent}%`)
    }
    for (const card of [...plaza.squads.flatMap(squad => squad.cards), ...plaza.unassigned]) {
      const locator = villager(card.seat)
      await expect(locator).toHaveAccessibleName(card.label)
      const progress = locator.locator('.ppt-plaza-card__done')
      if (card.progress.complete) await expect(progress).toHaveClass(/ppt-plaza-card__done--all/)
      else await expect(progress).toHaveText(`${card.progress.done}/${card.progress.total}`)
    }
    await expect(overdue(25)).toHaveCount(1)
    await expect(overdue(24)).toHaveCount(0)
  }, async () => {
    await day(page, '2026-11-10').click()
    await expect(overdue(25)).toHaveCount(1)
    await expect(overdue(24)).toHaveCount(0)
  })
})

test('所看日期切換頁首達成率與填色寬度', async ({ page }) => {
  await checkViewedData(page, async ({ rows, date }) => {
    const rate = completionRate({ ...rateRowsOf(rows), date })
    await expect(page.locator('.ppt-work-topbar__rate-value')).toHaveText(`${ratePercent(rate)}%`)
    await expect.poll(() => page.locator('.ppt-work-topbar__fill').evaluate(element => Number.parseFloat(element.style.width))).toBeCloseTo(rate * 100)
  })
})

test('切回工作畫面與重新整理都回到今天並收起月曆', async ({ page }) => {
  await enter(page)
  const navigate = name => page.evaluate(value => window.__pptTest.shell.navigate(value), name)
  const selectDate = async () => {
    await toggle(page).click()
    await day(page, otherKey).click()
    await checkDay(page, { viewed, month: november, selected })
  }
  await selectDate()
  await navigate('map')
  await expect(page.getByRole('region', { name: '小鎮地圖' })).toBeVisible()
  await navigate('work')
  await checkDay(page)
  await selectDate()
  await page.reload()
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await navigate('work')
  await checkDay(page)
})

for (const picked of [false, true]) {
  test(`跨午夜後${picked ? '保留明確選取日期' : '一分鐘內跟隨裝置日期'}`, async ({ page }) => {
    const time = new Date('2026-11-15T23:59:20+08:00')
    await enter(page, { time, running: true })
    await checkDay(page)
    if (picked) {
      await toggle(page).click()
      await day(page, otherKey).click()
      await toggle(page).click()
    } else {
      await toggle(page).click()
      await day(page, otherKey).click()
      await day(page, todayKey).click()
      await toggle(page).click()
    }
    await page.clock.fastForward(60_000)
    await expect(dateRow(page).locator('time')).toHaveText(picked ? viewed : '11/16（一）')
    await expect(dateRow(page).getByRole('button', backName)).toHaveCount(picked ? 1 : 0)
    await expect(dateRow(page).getByText('今天', { exact: true })).toHaveCount(picked ? 0 : 1)
    if (picked) {
      await dateRow(page).getByRole('button', backName).click()
      await expect(dateRow(page).locator('time')).toHaveText('11/16（一）')
    }
  })
}

for (const [width, height] of [[1440, 900], [1180, 820], [1024, 820], [820, 820], [390, 844]]) {
  test(`${width} 寬的按鈕與字級有足夠尺寸，沒有水平捲動，窄版日期格可點`, async ({ page }) => {
    await enter(page, { width, height })
    const check = async (open) => {
      const buttons = await page.locator('.ppt-journal button').all()
      const sizes = await Promise.all(buttons.map(button => button.evaluate(controlHitArea)))
      const measured = await page.locator('.ppt-journal').evaluate(root => {
        const dates = [...root.querySelectorAll('[data-date]')]
        const text = [...root.querySelectorAll('*')].filter(node =>
          [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim()))
        const cal = root.querySelector('[role="dialog"]')?.getBoundingClientRect()
        return {
          fontSize: Math.min(...text.map(node => Number.parseFloat(getComputedStyle(node).fontSize))),
          docWidth: document.documentElement.scrollWidth,
          windowWidth: innerWidth,
          calendarFits: !cal || (cal.left >= 0 && cal.right <= innerWidth),
          clickableDates: dates.filter(date => {
            const { x, y, width, height } = date.getBoundingClientRect()
            return date.contains(document.elementFromPoint(x + width / 2, y + height / 2))
          }).length,
        }
      })
      expect(Math.min(...sizes.map(size => size.width))).toBeGreaterThanOrEqual(44)
      expect(Math.min(...sizes.map(size => size.height))).toBeGreaterThanOrEqual(44)
      expect(measured.fontSize).toBeGreaterThanOrEqual(12)
      expect(measured.docWidth).toBe(measured.windowWidth)
      expect(measured.calendarFits).toBe(true)
      if (open && width <= 820) expect(measured.clickableDates).toBe(35)
    }
    await check(false)
    await toggle(page).click()
    await check(true)
    await day(page, otherKey).click()
    await expect(calendar(page)).toBeVisible()
    await check(true)
  })
}

test('日誌條與月曆的可見字、提示與無障礙名稱都在定案清單內', async ({ page }) => {
  await enter(page)
  const text = () => page.locator('.ppt-journal').evaluate(root => [...root.querySelectorAll('*')].flatMap(element =>
    [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()).map(node => node.textContent.trim())))
  const labels = () => page.locator('.ppt-journal').evaluate(root =>
    [...root.querySelectorAll('[title], [aria-label]')].flatMap(element =>
      [element.title, element.getAttribute('aria-label')].filter(Boolean)))
  await expect(toggle(page)).toHaveAccessibleName('展開月曆')
  expect(await labels()).toEqual(['展開月曆', '展開月曆'])
  expect(await text()).toEqual(['村莊日誌', '11/15（日）', '今天'])
  await toggle(page).click()
  for (const isOther of [false, true]) {
    if (isOther) await day(page, otherKey).click()
    const prefix = isOther ? ['村莊日誌', '11/18（三）', '回到今天', november, '回到今天'] : ['村莊日誌', '11/15（日）', '今天', november]
    const expectedDates = [...Array.from({ length: 30 }, (_, i) => `11 月 ${i + 1} 日`), ...Array.from({ length: 5 }, (_, i) => `12 月 ${i + 1} 日`)]
    const numbers = expectedDates.map(label => label.split(' ')[2])
    const expectedLabels = ['收起月曆', '收起月曆', ...(isOther ? ['回到今天'] : []), '月曆', '上個月', '上個月', '下個月', '下個月',
      ...(isOther ? ['回到今天'] : []), ...expectedDates.flatMap(label => [label, label])]
    expect(await text()).toEqual([...prefix, ...'日一二三四五六', ...numbers])
    expect(await labels()).toEqual(expectedLabels)
    const buttons = await calendar(page).locator('[data-date]').all()
    for (const [index, button] of buttons.entries()) await expect(button).toHaveAccessibleName(expectedDates[index])
  }
  await toggle(page).click()
  expect(await labels()).toEqual(['展開月曆', '展開月曆', '回到今天'])
  expect(await text()).toEqual(['村莊日誌', '11/18（三）', '回到今天'])
})

test('立體小圖在像素比 1 選用 1 倍檔，攔掉圖片後保留原尺寸和標題', async ({ page }) => {
  await enter(page)
  const picture = page.locator('.ppt-journal .ppt-icon')
  const image = picture.locator('img')
  await expect.poll(() => image.evaluate(element => new URL(element.currentSrc).pathname)).toMatch(/\/village-journal-[^/]+\.png$/)
  const before = await picture.boundingBox()
  expect([before.width, before.height]).toEqual([20, 20])
  await page.route(/\/village-journal[^/]*\.png$/, route => route.abort())
  await page.reload()
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.getByRole('heading', { name: '村莊日誌' })).toBeVisible()
  await expect(image).toHaveCount(0)
  expect(await picture.boundingBox()).toEqual(before)
})

test.describe('高解析度', () => {
  test.use({ deviceScaleFactor: 2 })
  test('立體小圖在像素比 2 選用兩倍檔，顯示尺寸仍是二十見方', async ({ page }) => {
    await enter(page)
    const image = page.locator('.ppt-journal img')
    await expect.poll(() => image.evaluate(element => decodeURIComponent(new URL(element.currentSrc).pathname))).toMatch(/\/village-journal@2x-[^/]+\.png$/)
    await expect(image).toHaveCSS('width', '20px')
    await expect(image).toHaveCSS('height', '20px')
  })
})

test('一般與減少動態設定下日誌開合、換月皆無轉場或動畫', async ({ page }) => {
  await enter(page)
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion })
    const noMotion = async () => {
      expect(await page.locator('.ppt-journal').evaluate(root => [root, ...root.querySelectorAll('*')].every(element => {
        const style = getComputedStyle(element)
        return style.animationDuration === '0s' && style.transitionDuration === '0s' && element.getAnimations().length === 0
      }))).toBe(true)
    }
    await noMotion()
    await toggle(page).click()
    await noMotion()
    await monthRow(page).getByRole('button', { name: '下個月' }).click()
    await noMotion()
    await toggle(page).click()
    await noMotion()
  }
})
