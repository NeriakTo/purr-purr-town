import { expect, test } from '@playwright/test'

// 村民廣場的版面：每列張數只看村民廣場寬度、村民卡的外觀與卡上位置、小隊標題列。
// 狀態一律經測試入口（window.__pptTest）帶入；等村民卡出現後才量。
const READY = '.ppt-app[data-app-status="ready"]'
const PLAZA_COL = '.ppt-work-page > [data-ppt-work-col="3"]'
const squadCards = code => `[data-ppt-squad="${code}"] .ppt-plaza-card`

async function openWorkPage(page, width, height = 900) {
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

const rectOf = element => {
  const rect = element.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
}
const box = (page, selector) => page.locator(selector).first().evaluate(rectOf)
const boxes = (page, selector) => page.locator(selector).evaluateAll(elements => elements.map(element => {
  const rect = element.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
}))

// 變數在瀏覽器裡算出來的值（拿一個暫時的元素套上去讀計算後樣式）。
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

async function expectStyles(page, selector, expected, label = selector) {
  const resolved = await resolveVars(page, Object.entries(expected).filter(([, value]) => value.includes('var(')))
  const actual = await computed(page, selector, Object.keys(expected))
  for (const [property, value] of Object.entries(expected)) {
    expect(actual[property], `${label} 的 ${property}`).toBe(value.includes('var(') ? resolved[`${property}|${value}`] : value)
  }
}

// 第一列：和第一張卡同一個 y 的卡。
function firstRow(cards) {
  return cards.filter(card => Math.abs(card.y - cards[0].y) < 1)
}

async function moveToSquadA(page, seats) {
  for (const seat of seats) await page.evaluate(n => window.__pptTest.plaza.updateStudent(n, { group_key: 'A' }), seat)
  await expect(page.locator(squadCards('A'))).toHaveCount(4 + seats.length)
}

for (const [width, perRow] of [[1440, 5], [1180, 4], [1163, 4], [1024, 3]]) {
  test(`每列張數（寬度 ${width}）：A 隊排到 7 人，第一列 ${perRow} 張，其餘換到下一列；卡寬不小於 137、同列相差不超過 1、格距 6`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, width)
    await moveToSquadA(page, [5, 6, 7])
    const cards = await boxes(page, squadCards('A'))
    const row = firstRow(cards)
    expect(row).toHaveLength(perRow)
    for (const card of cards.slice(perRow)) expect(card.y).toBeGreaterThan(row[0].bottom)
    for (const card of row) {
      expect(card.width).toBeGreaterThanOrEqual(137)
      expect(Math.abs(card.width - row[0].width)).toBeLessThanOrEqual(1)
    }
    for (let index = 1; index < row.length; index++) expect(row[index].x - row[index - 1].right).toBeCloseTo(6, 1)
    expect(cards[perRow].y - row[0].bottom).toBeCloseTo(6, 1)
    expect(pageErrors).toEqual([])
  })
}

test('每列張數看的是村民廣場寬度：1180 時把第三欄欄框暫時設成 836 寬，A 隊第一列變成 5 張', async ({ page }) => {
  await openWorkPage(page, 1180)
  await moveToSquadA(page, [5, 6, 7])
  expect(firstRow(await boxes(page, squadCards('A')))).toHaveLength(4)
  await page.locator(PLAZA_COL).evaluate(element => { element.style.flex = 'none'; element.style.width = '836px' })
  expect((await box(page, PLAZA_COL)).width).toBe(836)
  expect(firstRow(await boxes(page, squadCards('A')))).toHaveLength(5)
})

for (const width of [1000, 820, 390]) {
  test(`每列張數（寬度 ${width}）：容器 1024 以下一列 3 張平分`, async ({ page }) => {
    await openWorkPage(page, width)
    await moveToSquadA(page, [5, 6, 7])
    const cards = await boxes(page, squadCards('A'))
    const row = firstRow(cards)
    expect(row).toHaveLength(3)
    for (const card of row) expect(Math.abs(card.width - row[0].width)).toBeLessThanOrEqual(1)
  })
}

const CARD_STYLE = {
  height: '93px', 'background-color': 'var(--ppt-card)', 'border-top-color': 'var(--ppt-v4-line)', 'border-top-width': '1px',
  'border-top-style': 'solid', 'border-top-left-radius': 'var(--ppt-v4-r-card)',
}

for (const width of [1180, 1440]) {
  test(`卡片外觀（寬度 ${width}）：卡高 93、底色框線圓角是指定變數；陰影第一層是各隊旗色窄條、接硬底陰影；頭像格 59、頭像 40 見方貼底置中，窄條不碰頭像格`, async ({ page }) => {
    await openWorkPage(page, width)
    await expectStyles(page, squadCards('A'), CARD_STYLE, '村民卡')
    for (const code of ['A', 'B', 'C', 'D', 'E', 'F']) {
      const flag = `var(--ppt-flag-${code.toLowerCase()})`
      const want = await resolveVars(page, [['box-shadow', `inset 4px 0 0 ${flag}, var(--ppt-v4-sh-card)`]])
      const shadows = await page.locator(squadCards(code)).evaluateAll(cards => cards.map(card => getComputedStyle(card).boxShadow))
      expect(shadows.length).toBe(4)
      for (const shadow of shadows) expect(shadow, `${code} 隊的卡`).toBe(Object.values(want)[0])
    }
    const parts = await page.locator(squadCards('A')).evaluateAll(cards => cards.map(card => {
      const rect = element => element.getBoundingClientRect()
      const cell = card.querySelector('.ppt-plaza-card__cell')
      const avatar = card.querySelector('.ppt-avatar')
      return {
        card: rect(card).toJSON(), cell: rect(cell).toJSON(), avatar: rect(avatar).toJSON(),
        border: parseFloat(getComputedStyle(card).borderLeftWidth), cellBackground: getComputedStyle(cell).backgroundColor,
        cellRadius: getComputedStyle(cell).borderTopLeftRadius,
      }
    }))
    const want = await resolveVars(page, [['background-color', 'var(--ppt-sea)'], ['border-top-left-radius', 'var(--ppt-r-1)']])
    for (const { card, cell, avatar, border, cellBackground, cellRadius } of parts) {
      expect(cell.height).toBeCloseTo(59, 1)
      expect(cellBackground).toBe(want['background-color|var(--ppt-sea)'])
      expect(cellRadius).toBe(want['border-top-left-radius|var(--ppt-r-1)'])
      expect(avatar.width).toBe(40)
      expect(avatar.height).toBe(40)
      expect(Math.abs(avatar.bottom - cell.bottom)).toBeLessThanOrEqual(0.5)
      expect(Math.abs((avatar.x + avatar.width / 2) - (cell.x + cell.width / 2))).toBeLessThanOrEqual(1)
      expect(cell.x, '窄條（框線內 4 像素）不碰頭像格').toBeGreaterThanOrEqual(card.x + border + 4)
    }
  })
}

const PLACES = '.ppt-plaza-card__seat, .ppt-plaza-card__marks, .ppt-plaza-card__balance, .ppt-plaza-card__done, .ppt-plaza-card__name, .ppt-avatar, .ppt-plaza-card__cell'

async function cardParts(page, studentSeat) {
  return page.locator(`.ppt-plaza-card[aria-label^="${studentSeat}號 "]`).evaluate((card, selector) => {
    const out = { card: card.getBoundingClientRect().toJSON(), label: card.getAttribute('aria-label') }
    for (const element of card.querySelectorAll(selector)) {
      const name = element.classList.contains('ppt-avatar') ? 'avatar' : [...element.classList].find(item => item.startsWith('ppt-plaza-card__')).replace('ppt-plaza-card__', '')
      out[name] = { ...element.getBoundingClientRect().toJSON(), z: getComputedStyle(element).zIndex, text: element.textContent,
        scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }
    }
    return out
  }, PLACES)
}

const overlaps = (a, b) => a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom

async function seedForPlaces(page) {
  await page.evaluate(async () => {
    const t = window.__pptTest
    // 測試01：今天那一份準時（打勾）、過期那一份改成缺交（欠交，也是一筆待送）、一筆學生點收提議
    const [today] = (await t.workPage.seedTodayTasks([{ counts: { on_time: 2 } }])).tasks
    const past = await t.workPage.seedTodayTasks([{ dueOn: '2020-01-01', counts: { on_time: 25 } }])
    await t.workPage.setSubmissionStatus({ taskId: past.tasks[0].key.task_id, studentId: past.students[0].key.student_id, status: 'missing' })
    await t.plaza.addConfirmation({ seat: 1, taskId: today.key.task_id })
    await t.plaza.updateStudent(2, { name: '測試名字長達十二個字的人' })
    await t.plaza.updateStudent(3, { name: '測試小明' })
    for (const [seat, balance] of [[5, 90], [6, 10000], [7, 100000], [8, 1000000]]) await t.plaza.setBalance(seat, balance)
  })
  await expect(page.locator('.ppt-plaza-card[aria-label^="8號 "] .ppt-plaza-card__balance')).toHaveText('1000🍪')
}

for (const width of [1440, 1180, 1163]) {
  test(`卡上位置（寬度 ${width}）：座號左上、標記右上、餘額左下、完成數右下、姓名在頭像下方；座號與標記不壓頭像；姓名與餘額徽章照規則`, async ({ page }) => {
    await openWorkPage(page, width)
    await seedForPlaces(page)
    const first = await cardParts(page, 1)
    expect(first.label).toBe('1號 測試01，欠交，待送，學生點收待確認，今天的作業完成數 1/1，餘額 1🍪')
    const { cell, seat, marks, balance, done, name, avatar } = first
    expect(seat.x - cell.x).toBeCloseTo(2, 0)
    expect(seat.y - cell.y).toBeCloseTo(2, 0)
    expect(cell.right - marks.right).toBeCloseTo(2, 0)
    expect(marks.y - cell.y).toBeCloseTo(1, 0)
    expect(balance.x - cell.x).toBeCloseTo(2, 0)
    expect(cell.bottom - balance.bottom).toBeCloseTo(2, 0)
    expect(cell.right - done.right).toBeCloseTo(2, 0)
    expect(cell.bottom - done.bottom).toBeCloseTo(2, 0)
    expect(name.y).toBeGreaterThanOrEqual(avatar.bottom)
    expect(overlaps(seat, avatar), '座號壓到頭像').toBe(false)
    expect(overlaps(marks, avatar), '標記壓到頭像').toBe(false)
    for (const part of [seat, marks, balance, done]) expect(part.z).toBe('2')

    // 四個字不截斷；十二個字用省略號、卡片名稱裡有完整姓名
    const short = await cardParts(page, 3)
    expect(short.name.text).toBe('測試小明')
    expect(short.name.scrollWidth).toBeLessThanOrEqual(short.name.clientWidth)
    const long = await cardParts(page, 2)
    expect(long.name.scrollWidth).toBeGreaterThan(long.name.clientWidth)
    expect(await computed(page, '.ppt-plaza-card[aria-label^="2號 "] .ppt-plaza-card__name', ['text-overflow'])).toEqual({ 'text-overflow': 'ellipsis' })
    expect(long.label.startsWith('2號 測試名字長達十二個字的人')).toBe(true)

    // 餘額徽章：兩位數不得壓到頭像；三位數以上可以蓋住頭像左下角；徽章在頭像上層、不截字
    for (const [seat, text, mayOverlap] of [[5, '90💎', false], [6, '10🍪', false], [7, '100🍪', true], [8, '1000🍪', true]]) {
      const parts = await cardParts(page, seat)
      expect(parts.balance.text).toBe(text)
      expect(parts.balance.scrollWidth, `${text} 截字`).toBeLessThanOrEqual(parts.balance.clientWidth)
      if (!mayOverlap) expect(parts.balance.right, `${text} 壓到頭像`).toBeLessThanOrEqual(parts.avatar.x)
      const onTop = await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('.ppt-plaza-card__balance')),
        [parts.balance.x + parts.balance.width - 3, parts.balance.y + parts.balance.height / 2])
      expect(onTop, `${text} 在頭像上層`).toBe(true)
    }
  })
}

for (const width of [1180, 1440]) {
  test(`小隊標題列（寬度 ${width}）：高 44、一列；小旗、組名、組長、達成率條、百分比依序；填色寬度照比例；全員準時時「全員達成」取代達成率條`, async ({ page }) => {
    await openWorkPage(page, width)
    // A 隊四人準時；B 隊兩人準時、兩人遲交（遲交不算進小隊）；其餘待收
    await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([{ counts: { on_time: 6, late: 2 } }]))
    await expect(page.locator('[data-ppt-squad="B"] .ppt-plaza-squad__pct')).toHaveText('50%')
    const head = code => `[data-ppt-squad="${code}"] .ppt-plaza-squad__head`
    for (const code of ['A', 'B', 'C']) {
      const header = await box(page, head(code))
      expect(header.height).toBeCloseTo(44, 1)
      const items = await page.locator(`${head(code)} .ppt-plaza-flag, ${head(code)} .ppt-plaza-squad__name, ${head(code)} .ppt-plaza-squad__leader, ${head(code)} .ppt-plaza-bar, ${head(code)} .ppt-plaza-allok, ${head(code)} .ppt-plaza-squad__pct`).evaluateAll(elements => elements.map(element => ({ name: element.getAttribute('class'), ...element.getBoundingClientRect().toJSON() })))
      for (let index = 1; index < items.length; index++) expect(items[index].x, items[index].name).toBeGreaterThan(items[index - 1].x)
      for (const item of items) {
        expect(item.y, item.name).toBeGreaterThanOrEqual(header.y)
        expect(item.bottom, item.name).toBeLessThanOrEqual(header.bottom)
      }
      const flagFill = await page.locator(`${head(code)} .ppt-plaza-flag path`).nth(2).evaluate(path => getComputedStyle(path).fill)
      expect(flagFill).toBe(Object.values(await resolveVars(page, [['color', `var(--ppt-flag-${code.toLowerCase()})`]]))[0])
    }
    await expect(page.locator('[data-ppt-squad="A"] .ppt-plaza-allok')).toHaveText('全員達成')
    await expect(page.locator('[data-ppt-squad="A"] .ppt-plaza-bar')).toHaveCount(0)
    await expect(page.locator('[data-ppt-squad="A"] .ppt-plaza-squad__pct')).toHaveText('100%')
    await expect(page.locator('[data-ppt-squad="C"] .ppt-plaza-squad__pct')).toHaveText('0%')
    await expect(page.locator('[data-ppt-squad="B"] .ppt-plaza-squad__leader')).toHaveText('組長 測試05')

    const bar = await page.locator('[data-ppt-squad="B"] .ppt-plaza-bar').evaluate(element => ({
      inner: element.clientWidth, fill: element.querySelector('.ppt-plaza-bar__fill').getBoundingClientRect().width,
      hidden: element.getAttribute('aria-hidden'), width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height,
    }))
    expect(bar).toMatchObject({ hidden: 'true', width: 80, height: 10 })
    expect(Math.abs(bar.fill - bar.inner * 0.5)).toBeLessThanOrEqual(1)

    await expectStyles(page, head('B'), {
      'background-color': 'var(--ppt-v4-tint)', 'box-shadow': 'inset 0 -2px 0 var(--ppt-v4-divider)',
      'border-top-left-radius': 'calc(var(--ppt-v4-r-col) - 1px)', 'border-top-right-radius': 'calc(var(--ppt-v4-r-col) - 1px)',
    }, '小隊標題列')
    await expectStyles(page, '[data-ppt-squad="B"]', {
      'border-top-color': 'var(--ppt-v4-line)', 'border-top-width': '1px', 'border-top-left-radius': 'var(--ppt-v4-r-col)', 'background-color': 'var(--ppt-card)',
    }, '小隊外框')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-bar', {
      'border-top-color': 'var(--ppt-btn-line)', 'border-top-left-radius': 'var(--ppt-r-1)', 'background-color': 'var(--ppt-track)',
    }, '達成率條')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-bar__fill', { 'background-color': 'var(--ppt-bar)' }, '達成率條填色')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-squad__name', { 'font-size': '16px', 'font-weight': '700', color: 'var(--ppt-text)' }, '組名')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-squad__leader', { 'font-size': '12px', color: 'var(--ppt-text-2-wood)' }, '組長')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-squad__pct', { 'font-size': '12px', 'font-weight': '700', 'text-align': 'right', 'min-width': '30px' }, '百分比')
    await expectStyles(page, '[data-ppt-squad="A"] .ppt-plaza-allok', {
      'background-color': 'var(--ppt-ok-bg)', color: 'var(--ppt-ok-fg)', 'border-top-color': 'var(--ppt-ok-fg)', 'border-top-left-radius': 'var(--ppt-r-2)',
    }, '全員達成')

    const squads = await boxes(page, '.ppt-plaza-squad')
    for (let index = 1; index < squads.length; index++) expect(squads[index].y - squads[index - 1].bottom).toBeCloseTo(10, 1)
    const title = await box(page, '.ppt-plaza__title')
    expect(squads[0].y - title.bottom).toBeCloseTo(6, 1)
  })
}
