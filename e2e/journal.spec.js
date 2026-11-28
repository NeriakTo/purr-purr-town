import { expect, test } from '@playwright/test'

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
    await checkStyle(first.locator('.ppt-journal__title'), { 'min-height': '44px', gap: '8px', 'justify-content': 'space-between' })
    await checkStyle(first.getByRole('heading'), { 'font-size': '20px', 'font-weight': '700', color: 'var(--ppt-text)', gap: '6px' })
    await checkStyle(toggle(page), {
      width: '44px', height: '44px', 'border-top-width': '1px', 'border-top-color': 'var(--ppt-btn-line)',
      'border-radius': 'var(--ppt-r-2)', 'background-color': 'var(--ppt-card)', 'box-shadow': 'var(--ppt-v4-sh-btn)',
    })
    await checkStyle(dateRow(page), { height: '44px', 'margin-top': '6px', 'padding-left': '2px', 'padding-right': '2px', gap: '8px' })
    await checkStyle(dateRow(page).locator('time'), { 'font-size': '16px', 'font-weight': '700', color: 'var(--ppt-text)', 'white-space': 'nowrap' })
    await checkStyle(dateRow(page).getByText('今天', { exact: true }), {
      'font-size': '12px', 'font-weight': '700', color: 'var(--ppt-ocean-press)', 'border-radius': 'var(--ppt-r-1)',
      'border-top-width': '1px', 'border-top-color': 'var(--ppt-ocean)', 'background-color': 'var(--ppt-ocean-tint)', 'line-height': '17px',
      'padding-left': '4px', 'padding-right': '4px',
    })
    await expect(page.locator(`${column} > .ppt-work-scroll`)).toHaveCount(0)
    await expect(calendar(page)).toHaveCount(0)
    await toggle(page).click()
    await expect(calendar(page)).toBeVisible()
    await checkStyle(toggle(page), { 'border-top-width': '2px', 'border-top-color': 'var(--ppt-ocean)', 'background-color': 'var(--ppt-ocean-tint)' })
    await expect(toggle(page).locator('svg')).toHaveCSS('transform', 'matrix(-1, 0, 0, -1, 0, 0)')
    await toggle(page).click()
    await expect(calendar(page)).toHaveCount(0)
  })
}

const dateRow = page => page.locator('.ppt-journal__date')
const monthRow = page => page.locator('.ppt-journal__month')
const day = (page, date) => calendar(page).locator(`button[data-date="${date}"]`)
const backName = { name: '回到今天', exact: true }
const sync = page => page.locator('[data-sync-kind]')

async function readSync(page) {
  const indicator = await sync(page).evaluate(element => [element.textContent, element.dataset.syncKind])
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

for (const [width, height, overlap] of [[1180, 820, 104], [1440, 900, 64]]) {
  test(`${width} 寬依序操作八步，只有收折鈕能關閉月曆，本機待送不變`, async ({ page }) => {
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
    await page.mouse.click(blank.x, blank.y)
    await check({ viewed, month: november, selected })
    await page.keyboard.press('Escape')
    await check({ viewed, month: november, selected })
    await monthRow(page).getByRole('button', backName).click()
    await check({ month: november })
    await toggle(page).click()
    await check()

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
    expect(popup.height).toBe(313)
    expect(Math.abs(popup.x - left.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(popup.y - (date.y + date.height + 4))).toBeLessThanOrEqual(1)
    expect(Math.abs(popup.y - left.y - 110)).toBeLessThanOrEqual(2)
    expect(popup.x + popup.width - second.x).toBe(overlap)
    expect(await calendar(page).evaluate(element => {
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
      'border-top-width': '2px', 'border-top-color': 'var(--ppt-ocean-press)', 'border-radius': 'var(--ppt-r-3)',
      'background-color': 'var(--ppt-card)', 'box-shadow': 'var(--ppt-sh-3)', 'z-index': '35',
      'padding-top': '6px', 'padding-left': '12px', 'padding-bottom': '10px',
    })

    await day(page, '2026-11-18').click()
    expect(await anchors()).toEqual(before)
    await toggle(page).click()
    expect(await anchors()).toEqual(before)
    await toggle(page).click()
    for (let i = 0; i < 3; i++) await monthRow(page).getByRole('button', { name: '上個月' }).click()
    await expect(monthRow(page)).toContainText('2026 年 8 月')
    expect((await calendar(page).boundingBox()).height - popup.height).toBe(45)
  })
}

test('月曆依星期、週末、鄰月、今天與選取分別畫日期格', async ({ page }) => {
  await enter(page)
  await toggle(page).click()
  await expect(monthRow(page).getByRole('button')).toHaveCount(2)
  await expect(calendar(page).locator('.ppt-journal__grid > span')).toHaveText([...'日一二三四五六'])
  await expect(calendar(page).locator('[data-date]')).toHaveCount(35)
  await page.mouse.move(1, 1)
  await checkStyle(day(page, '2026-11-01'), { 'background-color': 'var(--ppt-wood-pale)', 'border-radius': '50%', 'border-top-width': '2px', 'border-top-color': 'transparent', 'box-shadow': 'none' })
  await checkStyle(day(page, '2026-11-15'), { 'background-color': 'var(--ppt-ocean)', color: 'var(--ppt-on-ocean)', 'font-weight': '700', 'box-shadow': 'none' })
  await checkStyle(day(page, '2026-12-01'), { color: 'var(--ppt-text-2)', 'box-shadow': 'none' })
  await checkStyle(day(page, '2026-12-05'), { color: 'var(--ppt-text-2-wood)', 'background-color': 'var(--ppt-wood-pale)' })
  await day(page, '2026-11-18').click()
  await page.mouse.move(1, 1)
  await checkStyle(day(page, '2026-11-18'), { 'background-color': 'var(--ppt-card)', color: 'var(--ppt-ocean-press)', 'font-weight': '700', 'box-shadow': 'inset 0 0 0 2px var(--ppt-ocean-press)' })
  await toggle(page).click()
  await checkDay(page, { viewed })
  await toggle(page).click()
  await checkDay(page, { viewed, month: november, selected })
  await day(page, '2026-12-01').click()
  await checkDay(page, { viewed: '12/1（二）', month: '2026 年 12 月', selected: '12 月 1 日' })
  await dateRow(page).getByRole('button', backName).click()
  await checkDay(page, { month: november })
})
