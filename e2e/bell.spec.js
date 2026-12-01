import { deliveryDetails, seedDeliveryIssue, seedWaitingConnection } from './delivery-fixture.js'
import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { pinHeader, pinPrompt, saveTestPin, typeTestPin } from './pin-fixture.js'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

test.use({ timezoneId: 'Asia/Taipei', launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

const trigger = page => page.locator('[data-ppt-bell-slot] > .ppt-bell__trigger')
const panel = page => page.getByRole('region', { name: '通知', exact: true })
const status = page => page.locator('.ppt-band [data-sync-kind]')
const statusBox = (page, name) => name === 'work' ? page.locator('.ppt-work-topbar__waiting') : status(page)
const ready = page => page.locator('.ppt-class-name')

async function navigate(page, name) {
  await page.evaluate(name => window.__pptTest.shell.navigate(name), name)
  await expect(page.locator('[data-page="' + name + '"]')).toBeVisible()
}

async function open(page, name, width = 1180, height = 820, scrollbar = 0) {
  await page.setViewportSize({ width, height })
  await page.goto('./?demo=1')
  const overflow = scrollbar ? 'overflow-y: scroll; scrollbar-gutter: stable' : ''
  await page.addStyleTag({ content: `html { ${overflow} } html::-webkit-scrollbar { width: ${scrollbar}px }` })
  await expect(ready(page)).toHaveText('測試班')
  await expect(status(page)).toHaveAccessibleName('已同步')
  await navigate(page, name)
}

async function seed(page, sample) {
  await page.evaluate(sample => window.__pptTest.bell.seed(sample), sample)
}

async function openBell(page) {
  await trigger(page).click()
  await expect(panel(page)).toBeVisible()
}

for (const name of ['work', 'map']) {
  for (const [width, height] of [[1180, 820], [1440, 900], [820, 1180], [390, 844]]) {
    test(`${name} ${width}：44 方形、徽章與位置無關，清單符合錨點與寬度`, async ({ page }, info) => {
      await open(page, name, width, height)
      if (name === 'work') await saveTestPin(page)
      await seedWaitingConnection(page, 1)
      const seen = []
      for (const [student, badge] of [[0, ''], [2, '2'], [100, '99+']]) {
        await seed(page, { student })
        await expect(trigger(page)).toHaveAccessibleName(student ? `通知，${student} 件要處理` : '通知，目前沒有要處理的事')
        await expect(trigger(page)).toHaveText(badge)
        const button = await trigger(page).boundingBox()
        const sync = await statusBox(page, name).boundingBox()
        expect([button.width, button.height, button.x - sync.x - sync.width]).toEqual([44, 44, 6])
        expect(button.y + button.height / 2).toBeCloseTo(sync.y + sync.height / 2, 0)
        const date = name === 'map' ? page.locator('.ppt-map-topbar time') : page.locator('.ppt-journal time')
        await expect(date).toBeVisible()
        if (name === 'work') {
          const direct = page.locator('.ppt-work-topbar__nav > button').filter({ visible: true })
          await expect(direct).toHaveCount(width === 390 ? 2 : 12)
          if (width === 390) {
            const menu = page.getByRole('button', { name: '功能選單' })
            await menu.click()
            await expect(page.locator('.ppt-work-topbar__menu button')).toHaveText([
              '任務總覽', '村莊歷史', '橘喵商店', '財富榜', '課堂法寶', '座位表', '小隊管理', '評語助手', '村莊設定', '學生點收',
            ])
            await menu.click()
          }
        }
        await openBell(page)
        await expect(panel(page)).toHaveAttribute('id', await trigger(page).getAttribute('aria-controls'))
        await expect(panel(page)).toHaveText(student ? `學生點收 ${student} 則等你確認去確認` : '目前沒有要處理的事')
        const popup = await panel(page).boundingBox()
        expect(popup.width).toBe(width === 390 ? 358 : 360)
        const header = await page.locator('.ppt-header').boundingBox()
        if (width === 390) expect([popup.x, popup.y]).toEqual([16, header.y + header.height])
        else expect(popup.y).toBe(button.y + button.height + 6)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        seen.push({ student, button, sync, popup, header })
        await page.screenshot({ path: info.outputPath(`${name}-${width}-${student}.png`) })
        await trigger(page).click()
        await expect(panel(page)).toBeHidden()
      }
      expect(seen[0].button).toEqual(seen[1].button)
      expect(seen[1].button).toEqual(seen[2].button)
      await evidence(info, '頁首與鈴鐺量測', seen)
    })
  }

  test(`${name}：Enter、空白、Esc、Tab、點外還焦與共用視窗優先`, async ({ page }) => {
    await open(page, name)
    await seed(page, { student: 2 })
    const bell = trigger(page)
    await expect(bell).toHaveAttribute('aria-expanded', 'false')
    await bell.focus()
    await page.keyboard.press('Enter')
    await expect(bell).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Tab')
    await expect(panel(page).getByRole('button', { name: '去確認' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(panel(page)).toBeHidden()
    await expect(bell).toBeFocused()
    await page.keyboard.press('Space')
    await expect(panel(page)).toBeVisible()
    await page.keyboard.press('Space')
    await expect(panel(page)).toBeHidden()
    await expect(bell).toBeFocused()
    await openBell(page)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(panel(page).getByRole('button')).not.toBeFocused()
    await expect(panel(page)).toBeVisible()
    await page.mouse.click(5, 5)
    await expect(panel(page)).toBeHidden()
    await openBell(page)
    await seedDeliveryIssue(page)
    await deliveryDetails(page).click()
    await expect(panel(page)).toBeHidden()
    await expect(page.getByRole('dialog', { name: '連線與待送' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(deliveryDetails(page)).toBeFocused()
    await openBell(page)
    await page.evaluate(() => window.__pptTest.shell.openTestDialog())
    const dialog = page.getByRole('dialog', { name: '測試視窗' })
    await expect(dialog).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(panel(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(bell).toBeFocused()
  })
}

const TARGETS = [
  ['changed', '看這張卡', null, 8, '剛被改過'],
  ['replaced', '看這張卡', null, 3, '已取代'],
  ['attention', '去處理', '連線與待送'],
  ['student', '去確認', '待確認'],
  ['deferred', '去確認', '待確認'],
  ['login', '重新登入', '重新登入'],
  ['pause', '去處理', '連線與待送'],
  ['aged', '去處理', '連線與待送'],
]
const allKinds = {
  checkin: [{ kind: 'changed', seat: 8 }, { kind: 'replaced', seat: 3 }],
  issues: 3, student: 2, deferred: 1, login: true,
  queue: [{ status: 'paused', id: 'paused-1' }, { status: 'queued', id: 'aged-1', ageMs: 8 * 24 * 60 * 60 * 1000 }],
}
const row = (page, kind) => panel(page).locator('[data-ppt-bell-kind="' + kind + '"]')
const cardAt = (page, seat) => page.locator('.ppt-plaza-card[data-ppt-student="' + studentIdOf(seat) + '"]')

async function visitTarget(page, name, [kind, action, title, seat, marker], { resolve = false } = {}) {
  await navigate(page, name)
  await openBell(page)
  const oldName = await trigger(page).getAttribute('aria-label')
  const button = row(page, kind).getByRole('button', { name: action, exact: true })
  await button.click()
  await expect(panel(page)).toBeHidden()

  if (seat) {
    await expect(page.locator('[data-page="work"]')).toBeVisible()
    const card = cardAt(page, seat)
    await expect(card).toBeFocused()
    await expect(card).toBeInViewport()
    await expect(card).toHaveAttribute('data-ppt-bell-located', kind)
    await expect(page.locator('[data-ppt-bell-located]')).toHaveCount(1)
    await expect(card.getByText(marker, { exact: true })).toBeVisible()
    await expect(trigger(page)).toHaveAttribute('aria-label', oldName)
    if (resolve) await card.click()
  } else {
    const dialog = page.getByRole('dialog', { name: title, exact: true })
    await expect(dialog).toBeFocused()
    const target = dialog.locator('[data-ppt-bell-target="' + kind + '"]')
    await expect(target).toBeVisible()
    if (kind === 'pause') await expect(target).toHaveAttribute('data-ppt-bell-operation', 'paused-1')
    if (kind === 'aged') await expect(target).toHaveAttribute('data-ppt-bell-operation', 'aged-1')
    if (resolve) await page.evaluate(kind => window.__pptTest.bell.complete(kind), kind)
    await dialog.getByRole('button', { name: '關閉' }).click()
    await expect(dialog).toBeHidden()
    await expect(trigger(page)).toBeFocused()
  }
  if (!resolve) await expect(trigger(page)).toHaveAttribute('aria-label', oldName)
}

for (const name of ['work', 'map']) {
  test(`${name}：八種通知各自導向測試去處，開啟後留件、實際演練才減件`, async ({ page }, info) => {
    await open(page, name)
    await seed(page, allKinds)
    for (const target of TARGETS) await visitTarget(page, name, target)
    await navigate(page, name)
    await openBell(page)
    await page.screenshot({ path: info.outputPath(name + '-eight.png') })
    await trigger(page).click()

    for (const target of TARGETS) await visitTarget(page, name, target, { resolve: true })
    await expect(trigger(page)).toHaveAccessibleName('通知，3 件要處理')
    await openBell(page)
    await expect(row(page, 'attention')).toContainText('有 2 則沒有送成，要你決定')
    await expect(row(page, 'student')).toContainText('學生點收 1 則等你確認')
    for (const kind of ['changed', 'replaced', 'deferred', 'login', 'pause', 'aged']) {
      await expect(row(page, kind)).toHaveCount(0)
    }
    await trigger(page).click()
    await seed(page, { offline: true, login: true })
    await openBell(page)
    await expect(row(page, 'login')).toContainText('連線後可以重新登入')
    await expect(row(page, 'login').getByRole('button', { name: '重新登入' })).toBeDisabled()
    await row(page, 'login').getByRole('button', { name: '重新登入' }).evaluate(button => button.click())
    await expect(page.getByRole('dialog', { name: '重新登入' })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath(name + '-offline.png') })
  })
}

test('播報節點先存在，新事件逐條更新且在兩頁維持同一節點', async ({ page }, info) => {
  await open(page, 'work')
  const live = page.getByRole('status').and(page.locator('.ppt-bell__live'))
  await expect(live).toHaveAttribute('aria-live', 'polite')
  await expect(live).toBeEmpty()
  await page.evaluate(() => {
    const element = document.querySelector('.ppt-bell__live')
    window.bellSpoken = []
    window.bellLiveNode = element
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node.textContent) window.bellSpoken.push(node.textContent)
      }
    }).observe(element, { childList: true })
  })
  await seed(page, { student: 1 })
  await expect(live).toBeEmpty()
  await openBell(page)
  await trigger(page).click()
  await navigate(page, 'map')
  await expect(live).toBeEmpty()

  const expected = [
    '測試08 被別處改成請假，標記已取消', '測試03 原本有學生的提議，已由你取代',
    '有 3 則沒有送成，要你決定', '學生點收 2 則等你確認', '小野有 1 批等你確認',
    '登入到期，待送的先留在這台裝置', '同步暫停，卡在 1 筆', '有 1 筆放了超過 7 天還沒送出',
  ]
  for (const [index, [kind]] of TARGETS.entries()) {
    const event = { id: 'event-' + kind, kind }
    await page.evaluate(({ event, sample }) => window.__pptTest.bell.emit(sample, [event]), { event, sample: allKinds })
    await expect(live).toHaveText(expected[index])
    await page.evaluate(({ event, sample }) => window.__pptTest.bell.emit(sample, [event]), { event, sample: allKinds })
  }
  await openBell(page)
  await trigger(page).click()
  await navigate(page, 'work')
  expect(await page.evaluate(() => window.bellLiveNode === document.querySelector('.ppt-bell__live'))).toBe(true)
  expect(await page.evaluate(() => window.bellSpoken)).toEqual(expected)
  await page.evaluate(sample => window.__pptTest.bell.emit(sample, [{ id: 'second-aged', kind: 'aged' }]), allKinds)
  await expect.poll(() => page.evaluate(() => window.bellSpoken)).toEqual([...expected, expected.at(-1)])
  const cdp = await page.context().newCDPSession(page)
  const { nodes } = await cdp.send('Accessibility.getFullAXTree')
  const liveNode = nodes.find(node => node.properties?.some(prop => prop.name === 'live' && prop.value.value === 'polite') &&
    node.childIds?.some(id => nodes.find(child => child.nodeId === id)?.childIds?.some(textId =>
      nodes.find(text => text.nodeId === textId)?.name?.value === expected.at(-1))))
  expect(liveNode).toBeDefined()
  await evidence(info, '播報 DOM 與 Chromium 可及樹', {
    messages: await page.evaluate(() => window.bellSpoken), liveNode,
  })
})

async function evidence(info, name, data) {
  const path = info.outputPath(name + '.json')
  await writeFile(path, JSON.stringify(data, null, 2))
  await info.attach(name, { path, contentType: 'application/json' })
}

const fixedTime = new Date('2026-11-15T09:00:00+08:00')
const notes = [
  { id: 'a', text: '明天帶彩色筆', color: 0, rotation: 0 },
  { id: 'b', text: '週五交回條', color: 1, rotation: 0 },
  { id: 'c', text: '下週一校外教學', color: 2, rotation: 0 },
]

async function seedWork(page) {
  await page.evaluate(async notes => {
    await window.__pptTest.workPage.seedTodayTasks([{}, {}, {}])
    await window.__pptTest.board.seed({ notes, jobId: 'work' })
  }, notes)
  await expect(page.locator('.ppt-board__note')).toHaveCount(3)
  await expect(page.locator('.ppt-today__list > li')).toHaveCount(3)
  await expect(page.locator('.ppt-plaza-card')).toHaveCount(25)
}

for (const [width, height, columns, scrollbar = 0] of [[1180, 820, 4], [1180, 820, 4, 17], [1440, 900, 5]]) {
  test(`工作頁 ${width} 捲軸 ${scrollbar}：25 人、3 作業 3 公告，月曆及鈴鐺不移動三個定位點`, async ({ page }, info) => {
    await page.clock.setFixedTime(fixedTime)
    await open(page, 'work', width, height, scrollbar)
    await seedWork(page)
    await seed(page, { student: 2 })
    async function measure() {
      return page.evaluate(() => {
        const box = (selector, root = document) => root.querySelector(selector).getBoundingClientRect().toJSON()
        const card = document.querySelector('.ppt-plaza-card')
        return {
          scrollY, viewport: [document.documentElement.clientWidth, innerHeight],
          banners: document.querySelector('.ppt-banners').children.length,
          board: [box('.ppt-board h2'), box('.ppt-board__duty'), box('.ppt-board__note')],
          today: [box('.ppt-today__heading'), box('.ppt-today__publish'),
            ...[...document.querySelectorAll('.ppt-today__list > li')].map(li => li.getBoundingClientRect().toJSON())],
          firstCard: card.getBoundingClientRect().toJSON(),
          columns: getComputedStyle(card.parentElement).gridTemplateColumns.split(' ').length,
        }
      })
    }
    const initial = await measure()
    expect(initial.scrollY).toBe(0)
    expect(initial.viewport).toEqual([width - scrollbar, height])
    expect(initial.banners).toBe(0)
    expect(initial.today).toHaveLength(5)
    for (const box of [...initial.board, ...initial.today]) {
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.bottom).toBeLessThanOrEqual(height)
    }
    expect(initial.columns).toBe(columns)
    expect(initial.firstCard.width).toBeGreaterThanOrEqual(137)
    expect(initial.firstCard.y).toBeLessThanOrEqual(293)

    const calendar = page.getByRole('button', { name: /[展收][開起]月曆/ })
    const metrics = { initial }
    await calendar.click()
    await expect(page.getByRole('dialog', { name: '月曆' })).toBeVisible()
    metrics.calendarOpen = await measure()
    await openBell(page)
    metrics.bothOpen = await measure()
    await page.screenshot({ path: info.outputPath('兩個浮層.png') })
    await trigger(page).click()
    await calendar.click()
    metrics.closed = await measure()

    await seed(page, { checkin: allKinds.checkin, student: 2, deferred: 1 })
    metrics.checkin = await measure()
    await openBell(page)
    if (width === 1180 && !scrollbar) await page.screenshot({ path: info.outputPath('點收演練-五件.png') })
    await trigger(page).click()
    await page.evaluate(() => window.__pptTest.bell.finishCheckin())
    await expect(trigger(page)).toHaveAccessibleName('通知，3 件要處理')
    metrics.checkinClosed = await measure()
    for (const state of Object.values(metrics)) expect(state).toEqual(initial)
    await evidence(info, '首屏與定位點', metrics)
  })
}

for (const [name, width] of [['work', 1180], ['work', 1163], ['map', 1180], ['map', 1024]]) {
  test(`${name} ${width}：長班名與「待送 128」保留日期規則、換列及控制項可達性`, async ({ page }, info) => {
    await open(page, name, width)
    if (name === 'work') await saveTestPin(page)
    await page.evaluate(async () => {
      await window.__pptTest.mapPage.renameClass('測試用的八字班名')
    })
    await seedWaitingConnection(page, 128)
    await expect(status(page)).toHaveAccessibleName('離線')
    await expect(page.locator('[data-banner=offline]')).toContainText('待送 128 筆')
    await expect(page.locator('.ppt-band time')).toBeVisible()
    await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: false }))
    await expect(status(page)).toHaveAccessibleName('待送 128')
    await page.evaluate(() => window.__pptTest.demoClass.createNeedsAttention(128))
    await expect(status(page)).toHaveAccessibleName('要處理 128')
    await seed(page, { issues: 128 })
    await expect(trigger(page)).toHaveAccessibleName('通知，128 件要處理')
    await expect(ready(page)).toHaveAttribute('title', '測試用的八字班名')
    const geometry = await page.evaluate(() => {
      const box = selector => document.querySelector(selector)?.getBoundingClientRect().toJSON()
      return {
        viewport: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
        band: box('.ppt-band'), card: box('.ppt-band-card'), title: box('.ppt-class-name'),
        sync: box('.ppt-work-topbar__waiting, .ppt-map-topbar [data-sync-kind]'), bell: box('.ppt-bell__trigger'), date: box('.ppt-band time'),
        nav: box('.ppt-work-topbar__nav, .ppt-map-topbar__actions'), island: box('.ppt-work-topbar__island'),
      }
    })
    expect(geometry.scrollWidth).toBe(width)
    expect([geometry.bell.width, geometry.bell.height]).toEqual([44, 44])
    expect(geometry.bell.left - geometry.sync.right).toBe(6)
    expect(Boolean(geometry.date)).toBe(name === 'map')
    expect(geometry.nav.y).toBe(geometry.card.y)
    await trigger(page).focus()
    await page.keyboard.press('Enter')
    await expect(row(page, 'attention').getByRole('button', { name: '去處理' })).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(row(page, 'attention').getByRole('button', { name: '去處理' })).toBeFocused()
    await page.screenshot({ path: info.outputPath('長班名與要處理128.png') })
    await evidence(info, '長班名頁首', geometry)
  })
}

test('受控換頁、切班、離班與登出會清除開啟狀態，PIN 視窗內無鈴鐺', async ({ page }) => {
  await open(page, 'work')
  await seed(page, allKinds)
  await openBell(page)
  await navigate(page, 'map')
  await expect(panel(page)).toBeHidden()
  await expect(trigger(page)).toHaveAccessibleName('通知，11 件要處理')
  await openBell(page)
  await page.evaluate(() => window.__pptTest.bell.switchClass())
  await expect(trigger(page)).toHaveCount(0)
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(status(page)).toHaveAccessibleName('已同步')
  await expect(trigger(page)).toHaveCount(0)
  await navigate(page, 'work')
  await seed(page, { student: 2 })
  await saveTestPin(page)
  await pinHeader(page).getByRole('button', { name: '鎖上', exact: true }).click()
  await pinHeader(page).getByRole('button', { name: '村莊設定', exact: true }).click()
  const student = pinPrompt(page)
  await expect(student).toBeVisible()
  await expect(student.locator('.ppt-bell__trigger')).toHaveCount(0)
  await expect(page.locator('.ppt-shell')).toHaveAttribute('inert', '')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '返回列表', exact: true }).click()
  await expect(trigger(page)).toHaveCount(0)

  const entering = page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(pinPrompt(page)).toBeVisible()
  await typeTestPin(page)
  await entering
  await expect(status(page)).toHaveAccessibleName('已同步')
  await seed(page, { student: 2 })
  await openBell(page)
  await page.evaluate(() => window.__pptTest.bell.signOut())
  await expect(trigger(page)).toHaveCount(0)
  await expect(panel(page)).toHaveCount(0)
  await expect(page.locator('.ppt-bell__live')).toHaveCount(0)
  const reentering = page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(pinPrompt(page)).toBeVisible()
  await typeTestPin(page)
  await reentering
  await expect(status(page)).toHaveAccessibleName('已同步')
  await expect(trigger(page)).toHaveCount(0)
  await expect(page.locator('.ppt-bell__live')).toBeEmpty()
})

test('390：超額、長名字、內捲及最後一列，連線外送為零', async ({ page }, info) => {
  const external = []
  page.on('request', request => {
    if (new URL(request.url()).origin !== new URL(info.project.use.baseURL).origin) external.push(new URL(request.url()).origin)
  })
  await open(page, 'work', 390, 844)
  const checkin = Array.from({ length: 7 }, (_, index) => ({
    kind: index % 2 ? 'changed' : 'replaced', seat: index + 1,
    name: index === 1 ? '測試長姓名看看這一句能不能完整顯示' : undefined,
  })).map(({ name, ...event }) => name ? { ...event, name } : event)
  await seed(page, { ...allKinds, checkin, student: 100, offline: true })
  await expect(trigger(page)).toHaveText('99+')
  await expect(trigger(page)).toHaveAccessibleName('通知，114 件要處理')
  await seedWaitingConnection(page, 1)
  await expect(status(page)).toBeVisible()
  const rate = await page.locator('.ppt-work-topbar__rate').boundingBox()
  const sync = await statusBox(page, 'work').boundingBox()
  expect(rate.x + rate.width <= sync.x || rate.y + rate.height <= sync.y).toBe(true)
  await openBell(page)
  await expect(row(page, 'overflow')).toHaveText('還有 3 人')
  await expect(row(page, 'overflow').getByRole('button')).toHaveCount(0)
  const before = await panel(page).evaluate(node => {
    const style = getComputedStyle(node)
    const token = key => style.getPropertyValue(key).trim()
    const metrics = (el, text = el.textContent) => {
      const { width, height } = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      return { width, height, font: parseFloat(style.fontSize), text, length: [...text].length, overflow: el.scrollWidth - el.clientWidth }
    }
    return {
      panel: node.getBoundingClientRect().toJSON(), scrollY, pageWidth: document.documentElement.scrollWidth,
      scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
      frame: style.borderColor, frameToken: token('--ppt-ocean-press'), frameWidth: style.borderWidth,
      shadow: style.boxShadow, shadowToken: token('--ppt-sh-3'), maxHeight: style.maxHeight,
      rows: [...node.querySelectorAll('.ppt-bell__row')].map(el => metrics(el, el.querySelector('.ppt-bell__text').textContent)),
      buttons: [...node.querySelectorAll('button')].map(el => metrics(el)),
      text: [...node.querySelectorAll('.ppt-bell__text, .ppt-bell__hint')].map(el => metrics(el)),
      icon: document.querySelector('.ppt-bell__trigger svg').getBoundingClientRect().toJSON(),
      badgeFont: getComputedStyle(document.querySelector('.ppt-bell__badge')).fontSize,
      animations: node.parentElement.getAnimations({ subtree: true }).length,
    }
  })
  await page.screenshot({ path: info.outputPath('手機超額.png') })
  expect(before.panel.width).toBe(358)
  expect(before.panel.x).toBe(16)
  expect(before.panel.bottom).toBeLessThanOrEqual(844)
  expect(before.panel.height).toBeLessThanOrEqual(0.6 * 844)
  expect(before.scrollHeight).toBeGreaterThan(before.clientHeight)
  expect(before.pageWidth).toBe(390)
  expect(before.frameWidth).toBe('2px')
  expect(before.frame).toBe('rgb(23, 86, 125)')
  expect(before.shadow).toBe('rgba(23, 46, 64, 0.26) 0px 8px 24px 0px')
  expect(before.icon.width).toBe(22)
  expect(before.badgeFont).toBe('12px')
  expect(before.animations).toBe(0)
  for (const item of [...before.rows, ...before.buttons]) {
    expect(item.width).toBeGreaterThanOrEqual(44)
    expect(item.height).toBeGreaterThanOrEqual(44)
    expect(item.overflow).toBe(0)
  }
  for (const item of [...before.text, ...before.buttons]) expect(item.font).toBeGreaterThanOrEqual(12)

  await panel(page).hover()
  await page.mouse.wheel(0, 1400)
  await expect(row(page, 'aged').getByRole('button')).toBeInViewport({ ratio: 1 })
  const after = await panel(page).evaluate(node => ({ scrollTop: node.scrollTop, scrollY }))
  expect(after.scrollTop).toBeGreaterThan(0)
  expect(after.scrollY).toBe(before.scrollY)
  await page.screenshot({ path: info.outputPath('手機捲到末列.png') })
  await evidence(info, '清單列、字級與內捲', { before, after, header: { rate, sync } })
  expect(external).toEqual([])
})

for (const kind of ['changed', 'replaced']) {
  test(`右下命中 ${kind}：原浮出位置可點到卡片並完成該則`, async ({ page }, info) => {
    await page.clock.setFixedTime(fixedTime)
    await open(page, 'work')
    await seedWork(page)
    const point = await page.locator('.ppt-plaza-card').evaluateAll(cards => {
      const card = cards.map(card => ({ card, rect: card.getBoundingClientRect() }))
        .filter(({ rect }) => rect.x > innerWidth / 2 && rect.y + 16 < innerHeight - 34 && rect.bottom > innerHeight - 130)
        .sort((a, b) => b.rect.right - a.rect.right || b.rect.y - a.rect.y)[0]
      if (!card) return null
      return {
        seat: Number(card.card.querySelector('.ppt-plaza-card__seat').textContent),
        x: Math.floor(card.rect.right - 16), y: Math.floor(Math.min(card.rect.bottom - 12, innerHeight - 44)),
        card: card.rect.toJSON(),
      }
    })
    expect(point).not.toBeNull()
    await seed(page, { checkin: [{ kind, seat: point.seat }] })
    await expect(trigger(page)).toHaveAccessibleName('通知，1 件要處理')
    if (process.env.PPT_BELL_BLOCK_RIGHT === '1') {
      await page.evaluate(({ x, y }) => {
        const blocker = document.createElement('div')
        blocker.dataset.hitBlocker = ''
        blocker.style.cssText = `position:fixed;top:${y - 15}px;left:${x - 70}px;width:90px;height:30px;z-index:49`
        document.body.append(blocker)
      }, point)
    }
    const hit = await page.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y)
      return { card: target.closest('.ppt-plaza-card')?.dataset.pptStudent, blocked: target.hasAttribute('data-hit-blocker'), scrollY }
    }, point)
    await evidence(info, '右下命中', { point, hit })
    expect(hit.card).toBe(studentIdOf(point.seat))
    expect(hit.scrollY).toBe(0)
    await expect(cardAt(page, point.seat)).toHaveAttribute('data-ppt-bell-mark', kind)
    await page.screenshot({ path: info.outputPath('右下卡片可操作.png') })
    await page.mouse.click(point.x, point.y)
    await expect(trigger(page)).toHaveAccessibleName('通知，目前沒有要處理的事')
  })
}

async function queueSnapshot(page) {
  return page.evaluate(() => window.__pptTest.bell.snapshot())
}

for (const pending of [0, 1]) {
  test(`佇列隔離 ${pending} 筆：兩頁開關、八類去處與處置演練逐步比對`, async ({ page }, info) => {
    await page.clock.setFixedTime(fixedTime)
    await open(page, 'work')
    if (pending) await page.evaluate(() => window.__pptTest.demoClass.createPending(1))
    await expect(status(page)).toHaveAccessibleName(pending ? '待送 1' : '已同步')
    const initial = await queueSnapshot(page)
    expect(initial.records).toHaveLength(pending)
    expect(initial.summary.q).toBe(pending)
    const seen = []
    for (const name of ['map', 'work']) {
      await navigate(page, name)
      await seed(page, allKinds)
      await openBell(page)
      await trigger(page).click()
      for (const target of TARGETS) {
        await visitTarget(page, name, target, { resolve: true })
        const snapshot = await queueSnapshot(page)
        expect(snapshot).toEqual(initial)
        seen.push({ page: name, target: target[0], snapshot })
      }
    }
    await evidence(info, '逐步佇列與同步摘要', { initial, seen })
  })
}
