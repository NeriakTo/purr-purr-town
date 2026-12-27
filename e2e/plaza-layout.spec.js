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

for (const [width, perRow] of [[1536, 6], [1440, 5], [1180, 4], [1163, 4], [1024, 3]]) {
  test(`每列張數（寬度 ${width}）：A 隊排到 7 人，第一列 ${perRow} 張，其餘換到下一列；卡寬 104～112、同列相差不超過 1、格距 8`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, width)
    await moveToSquadA(page, [5, 6, 7])
    const cards = await boxes(page, squadCards('A'))
    const row = firstRow(cards)
    expect(row).toHaveLength(perRow)
    for (const card of cards.slice(perRow)) expect(card.y).toBeGreaterThan(row[0].bottom)
    for (const card of row) {
      expect(card.width).toBeGreaterThanOrEqual(104)
      expect(card.width).toBeLessThanOrEqual(112)
      expect(Math.abs(card.width - row[0].width)).toBeLessThanOrEqual(1)
    }
    const grid = `[data-ppt-squad="A"] .ppt-plaza-grid`
    await expectStyles(page, grid, { 'column-gap': '8px', 'row-gap': '8px' })
    expect(cards[perRow].y - row[0].bottom).toBeCloseTo(8, 1)
    const squads = await boxes(page, '.ppt-plaza-squad')
    for (let index = 1; index < squads.length; index++) {
      expect(squads[index].x).toBeCloseTo(squads[0].x, 1)
      expect(squads[index].y).toBeGreaterThanOrEqual(squads[index - 1].bottom)
    }
    await expectStyles(page, '.ppt-work-page', { 'column-gap': width < 1280 ? '12px' : '16px' })
    expect((await box(page, '.ppt-work-col--journal')).width).toBe(width < 1280 ? 250 : 290)
    expect((await box(page, '.ppt-work-col--today')).width).toBe(width < 1280 ? 290 : 330)
    expect(pageErrors).toEqual([])
  })
}

test('1180 視窗縮窄第三欄使小隊內容寬小於 440 時排三張，還原後排四張', async ({ page }) => {
  await openWorkPage(page, 1180)
  await moveToSquadA(page, [5, 6, 7])
  const column = page.locator(PLAZA_COL)
  const grid = page.locator('[data-ppt-squad="A"] .ppt-plaza-grid')
  const initialWidth = (await box(page, PLAZA_COL)).width
  expect(firstRow(await boxes(page, squadCards('A')))).toHaveLength(4)
  await column.evaluate(element => { element.style.width = '480px' })
  expect((await box(page, PLAZA_COL)).width).toBe(480)
  expect(await grid.evaluate(element => element.clientWidth)).toBeLessThan(440)
  expect(firstRow(await boxes(page, squadCards('A')))).toHaveLength(3)
  await column.evaluate(element => element.style.removeProperty('width'))
  expect((await box(page, PLAZA_COL)).width).toBe(initialWidth)
  expect(firstRow(await boxes(page, squadCards('A')))).toHaveLength(4)
})

for (const width of [1000, 820, 390]) {
  test(`每列張數（寬度 ${width}）：小隊內容寬小於 440 時一列 3 張`, async ({ page }) => {
    await openWorkPage(page, width)
    await moveToSquadA(page, [5, 6, 7])
    const cards = await boxes(page, squadCards('A'))
    const row = firstRow(cards)
    const contentWidth = await page.locator('[data-ppt-squad="A"] .ppt-plaza-grid').evaluate(grid => grid.clientWidth)
    if (contentWidth >= 600 && width > 760) {
      expect(row).toHaveLength(Math.min(cards.length, Math.floor((contentWidth + 8) / 120)))
    } else expect(row).toHaveLength(contentWidth < 440 ? 3 : 4)
    for (const card of row) {
      expect(Math.abs(card.width - row[0].width)).toBeLessThanOrEqual(1)
      if (width === 390) expect(card.width).toBe(112)
      else expect(card.width).toBeGreaterThanOrEqual(104)
    }
    await expectStyles(page, '.ppt-work-page', { 'flex-direction': 'column' })
    expect((await box(page, PLAZA_COL)).y).toBeGreaterThanOrEqual((await box(page, '.ppt-work-col--today')).bottom)
  })
}

const CARD_STYLE = {
  height: '148px', 'background-color': 'var(--ppt-look-card)', 'border-top-color': 'var(--ppt-look-line)',
  'border-top-width': '1px', 'border-top-style': 'solid', 'border-top-left-radius': '14px',
  'box-shadow': 'var(--ppt-look-shadow-1)',
}

for (const width of [1180, 1440]) {
  test(`卡片外觀（寬度 ${width}）：高 148、圓角 14、1px 框、柔影，各隊頭像外框 64、圖 56，置中裁圓`, async ({ page }) => {
    await openWorkPage(page, width)
    for (const code of ['A', 'B', 'C', 'D', 'E', 'F']) {
      const cards = page.locator(squadCards(code))
      await expect(cards).toHaveCount(4)
      await expectStyles(page, squadCards(code), CARD_STYLE, code + ' 隊')
      const flag = `var(--ppt-look-flag-${code.toLowerCase()})`
      const background = `color-mix(in srgb, ${flag} 18%, var(--ppt-look-card))`
      const pic = squadCards(code) + ' .ppt-plaza-card__pic'
      await expectStyles(page, pic, { width: '64px', height: '64px', 'border-radius': '50%', 'background-color': background })
      await expectStyles(page, pic + ' img', { width: '56px', height: '56px', 'border-radius': '50%' })
      const parts = await cards.evaluateAll(elements => elements.map(card => {
        const ring = card.querySelector('.ppt-plaza-card__pic').getBoundingClientRect()
        const avatar = card.querySelector('.ppt-avatar').getBoundingClientRect()
        return { ring: ring.toJSON(), avatar: avatar.toJSON() }
      }))
      for (const { ring, avatar } of parts) {
        expect(avatar.y + avatar.height / 2).toBeCloseTo(ring.y + ring.height / 2, 1)
        expect(avatar.x + avatar.width / 2).toBeCloseTo(ring.x + ring.width / 2, 1)
      }
    }
  })
}

const PLACES = '.ppt-plaza-card__seat, .ppt-plaza-card__marks, .ppt-plaza-card__balance, .ppt-plaza-card__done, .ppt-plaza-card__name, .ppt-avatar'

async function cardParts(page, studentSeat) {
  return page.locator(`.ppt-plaza-card[aria-label^="${studentSeat}號 "]`).evaluate((card, selector) => {
    const out = { card: card.getBoundingClientRect().toJSON(), label: card.getAttribute('aria-label') }
    for (const element of card.querySelectorAll(selector)) {
      const name = element.classList.contains('ppt-avatar') ? 'avatar' : [...element.classList].find(item => item.startsWith('ppt-plaza-card__')).replace('ppt-plaza-card__', '')
      out[name] = { ...element.getBoundingClientRect().toJSON(), z: getComputedStyle(element).zIndex, text: element.textContent,
        scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }
    }
    out.badges = [...card.querySelectorAll('.ppt-plaza-mark')].map(element => element.getBoundingClientRect().toJSON())
    return out
  }, PLACES)
}

function circlesOverlap(a, b) {
  const distance = Math.hypot(a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2)
  return distance < (a.width + b.width) / 2
}

async function seedForPlaces(page) {
  await page.evaluate(async () => {
    const t = window.__pptTest
    // 測試01：今天那一份準時（打勾）、過期那一份改成缺交（欠交，也是一筆待送）
    await t.workPage.seedTodayTasks([{ counts: { on_time: 2 } }])
    const past = await t.workPage.seedTodayTasks([{ dueOn: '2020-01-01', counts: { on_time: 25 } }])
    await t.workPage.setSubmissionStatus({ taskId: past.tasks[0].key.task_id, studentId: past.students[0].key.student_id, status: 'missing' })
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
    expect(first.label).toBe('1號 測試01，欠交，待送，今天的作業完成數 1/1，餘額 1🍪')
    const { card, seat, marks, balance, done, name, avatar, badges } = first
    const centreX = card.x + card.width / 2
    const centreY = card.y + card.height / 2
    expect(seat.x).toBeGreaterThan(card.x)
    expect(seat.right).toBeLessThan(centreX)
    expect(seat.y).toBeGreaterThan(card.y)
    expect(seat.bottom).toBeLessThan(centreY)
    expect(marks.x).toBeGreaterThan(centreX)
    expect(marks.right).toBeLessThan(card.right)
    expect(marks.y).toBeCloseTo(seat.y, 1)
    expect(balance.x).toBeGreaterThan(card.x)
    expect(balance.right).toBeLessThan(centreX)
    expect(balance.y).toBeGreaterThan(name.bottom)
    expect(balance.bottom).toBeLessThan(card.bottom)
    expect(done.x).toBeGreaterThan(centreX)
    expect(done.right).toBeLessThan(card.right)
    expect(done.y).toBeGreaterThan(name.bottom)
    expect(done.bottom).toBeLessThan(card.bottom)
    expect(name.y).toBeGreaterThanOrEqual(avatar.bottom)
    expect(circlesOverlap(seat, avatar), '座號壓到頭像').toBe(false)
    for (const badge of badges) expect(circlesOverlap(badge, avatar), '標記壓到頭像').toBe(false)
    const cardSelector = '.ppt-plaza-card[aria-label^="1號 "]'
    const round = { width: '20px', height: '20px', 'border-radius': '50%' }
    await expectStyles(page, cardSelector + ' .ppt-plaza-card__seat', round)
    await expectStyles(page, cardSelector + ' .ppt-plaza-mark--overdue', round)
    await expectStyles(page, cardSelector + ' .ppt-plaza-mark--pending', round)
    await expectStyles(page, cardSelector + ' .ppt-plaza-card__name', { 'font-size': '15px', 'font-weight': '700' })
    await expectStyles(page, cardSelector + ' .ppt-plaza-card__balance', { height: '20px' })
    await expectStyles(page, cardSelector + ' .ppt-plaza-card__done', { 'font-size': '13px', 'font-weight': '700' })

    // 四個字不截斷；十二個字用省略號、卡片名稱裡有完整姓名
    const short = await cardParts(page, 3)
    expect(short.name.text).toBe('測試小明')
    expect(short.name.scrollWidth).toBeLessThanOrEqual(short.name.clientWidth)
    const long = await cardParts(page, 2)
    expect(long.name.scrollWidth).toBeGreaterThan(long.name.clientWidth)
    expect(await computed(page, '.ppt-plaza-card[aria-label^="2號 "] .ppt-plaza-card__name', ['text-overflow'])).toEqual({ 'text-overflow': 'ellipsis' })
    expect(long.label.startsWith('2號 測試名字長達十二個字的人')).toBe(true)

    // 餘額在卡底、頭像下方，保留完整文字與實際命中檢查。
    for (const [seat, text] of [[5, '90💎'], [6, '10🍪'], [7, '100🍪'], [8, '1000🍪']]) {
      const parts = await cardParts(page, seat)
      expect(parts.balance.text).toBe(text)
      expect(parts.balance.scrollWidth, `${text} 截字`).toBeLessThanOrEqual(parts.balance.clientWidth)
      expect(parts.balance.y, `${text} 壓到頭像`).toBeGreaterThanOrEqual(parts.avatar.bottom)
      const onTop = await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('.ppt-plaza-card__balance')),
        [parts.balance.x + parts.balance.width - 3, parts.balance.y + parts.balance.height / 2])
      expect(onTop, `${text} 在頭像上層`).toBe(true)
    }
  })
}

for (const width of [1180, 1440]) {
  test(`小隊標題列（寬度 ${width}）：高 24、一列；色點、組名、組長、達成率條、百分比依序；填色寬度照比例；全員準時時「全員達成」取代達成率條`, async ({ page }) => {
    await openWorkPage(page, width)
    // A 隊四人準時；B 隊兩人準時、兩人遲交（遲交不算進小隊）；其餘待收
    await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([{ counts: { on_time: 6, late: 2 } }]))
    await expect(page.locator('[data-ppt-squad="B"] .ppt-plaza-squad__pct')).toHaveText('50%')
    const head = code => `[data-ppt-squad="${code}"] .ppt-plaza-squad__head`
    for (const code of ['A', 'B', 'C']) {
      const header = await box(page, head(code))
      expect(header.height).toBeCloseTo(24, 1)
      const items = await page.locator(`${head(code)} .ppt-plaza-flag, ${head(code)} .ppt-plaza-squad__name, ${head(code)} .ppt-plaza-squad__leader, ${head(code)} .ppt-plaza-bar, ${head(code)} .ppt-plaza-allok, ${head(code)} .ppt-plaza-squad__pct`).evaluateAll(elements => elements.map(element => ({ name: element.getAttribute('class'), ...element.getBoundingClientRect().toJSON() })))
      for (let index = 1; index < items.length; index++) expect(items[index].x, items[index].name).toBeGreaterThan(items[index - 1].x)
      for (const item of items) {
        expect(item.y, item.name).toBeGreaterThanOrEqual(header.y)
        expect(item.bottom, item.name).toBeLessThanOrEqual(header.bottom)
      }
      await expectStyles(page, head(code) + ' .ppt-plaza-flag', {
        width: '10px', height: '10px', 'border-radius': '50%',
        'background-color': `var(--ppt-look-flag-${code.toLowerCase()})`,
      })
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
    expect(bar).toMatchObject({ hidden: 'true', width: 120, height: 6 })
    expect(Math.abs(bar.fill - bar.inner * 0.5)).toBeLessThanOrEqual(1)

    await expectStyles(page, '[data-ppt-squad="B"]', {
      'border-top-left-radius': '14px', 'background-color': 'var(--ppt-look-squad-bg)', 'padding-top': '12px',
    }, '小隊外框')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-bar', {
      'background-color': 'var(--ppt-look-track)',
    }, '達成率條')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-bar__fill', {
      'background-image': 'linear-gradient(90deg, var(--ppt-look-mint), var(--ppt-look-bar-end))',
    }, '達成率條填色')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-squad__name', { 'font-size': '15px', 'font-weight': '700', color: 'var(--ppt-look-text)' }, '組名')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-squad__leader', { 'font-size': '13px', color: 'var(--ppt-look-text-2)' }, '組長')
    await expectStyles(page, '[data-ppt-squad="B"] .ppt-plaza-squad__pct', { 'font-size': '13px', 'font-weight': '600', 'text-align': 'right', 'min-width': '38px' }, '百分比')
    await expectStyles(page, '[data-ppt-squad="A"] .ppt-plaza-allok', {
      height: '22px', 'background-color': 'var(--ppt-look-mint-tint)', color: 'var(--ppt-look-mint-deep)', 'border-top-left-radius': '6px',
    }, '全員達成')

    const squads = await boxes(page, '.ppt-plaza-squad')
    for (let index = 1; index < squads.length; index++) expect(squads[index].y - squads[index - 1].bottom).toBeCloseTo(12, 1)
    const title = await box(page, '.ppt-plaza__title')
    expect(squads[0].y - title.bottom).toBeCloseTo(14, 1)
  })
}
