import { revealWorkFunctions } from './work-menu-fixture.js'
import { deliveryDetails, seedDeliveryIssue, seedWaitingConnection } from './delivery-fixture.js'
import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { pinHeader, pinPrompt, saveTestPin } from './pin-fixture.js'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { skipDefaultDemoTasks } from './demo-fixture.js'

test.use({ timezoneId: 'Asia/Taipei', launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

const retired = page => page.locator('[data-ppt-bell-slot], .ppt-bell__trigger, .ppt-bell__live')
const connection = page => page.getByRole('dialog', { name: '連線與待送' })
const status = page => page.locator('.ppt-work-topbar__status [data-sync-kind], .ppt-map-topbar [data-sync-kind]')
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

const villager = (page, seat) => page.locator('.ppt-plaza-card[data-ppt-student="' + studentIdOf(seat) + '"]')
const passport = page => page.getByRole('dialog').filter({ has: page.locator('.ppt-passport') })

for (const name of ['work', 'map']) {
  for (const [width, height] of [[1180, 820], [1440, 900], [820, 1180], [390, 844]]) {
    test(`${name} ${width}：頁首沒有通知插槽，連線入口、日期和原功能可觸及`, async ({ page }, info) => {
      await open(page, name, width, height)
      if (name === 'work') await saveTestPin(page)
      await seedWaitingConnection(page, 1)
      await expect(retired(page)).toHaveCount(0)
      await expect(status(page)).toBeVisible()
      const date = page.locator(name === 'map' ? '.ppt-map-topbar time' : '.ppt-work-topbar time')
      await expect(date).toBeVisible()
      if (name === 'work') {
        const direct = page.locator('.ppt-work-topbar__nav > button').filter({ visible: true })
        const primary = ['任務總覽', '橘喵商店', '評語助手', '學生點收', '返回列表']
        const secondary = ['村莊歷史', '財富榜', '課堂法寶', '座位表', '小隊管理', '村莊設定']
        const showDirect = width !== 390
        await expect(direct).toHaveCount(showDirect ? primary.length : 0)
        for (const [index, label] of (showDirect ? primary : []).entries()) {
          await expect(direct.nth(index)).toHaveAccessibleName(label)
        }
        const menu = page.getByRole('button', { name: '更多功能', exact: true })
        await menu.click()
        await expect(page.locator('.ppt-work-topbar__menu button:visible')).toHaveText(showDirect ? secondary : [...primary, ...secondary])
        await menu.click()
      }
      await status(page).click()
      await expect(connection(page)).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await evidence(info, '連線入口量測', { sync: await status(page).boundingBox(), panel: await connection(page).boundingBox() })
    })
  }

  test(`${name}：連線面板 Enter、空白、Esc、Tab 與共用視窗回焦`, async ({ page }) => {
    await open(page, name)
    await seedDeliveryIssue(page)
    const sync = status(page)
    await sync.focus()
    await page.keyboard.press('Enter')
    await expect(connection(page)).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(connection(page).locator(':focus')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(connection(page)).toHaveCount(0)
    await expect(sync).toBeFocused()
    await page.keyboard.press('Space')
    await expect(connection(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sync).toBeFocused()
    await page.evaluate(() => window.__pptTest.shell.openTestDialog())
    await expect(page.getByRole('dialog', { name: '測試視窗' })).toBeFocused()
    await page.keyboard.press('Escape')
    await deliveryDetails(page).click()
    await expect(connection(page)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(deliveryDetails(page)).toBeFocused()
  })

  test(`${name}：一般異常由連線面板查看，點收更正從真護照開啟`, async ({ page }) => {
    await open(page, name)
    await seedDeliveryIssue(page)
    await deliveryDetails(page).click()
    await expect(connection(page)).toBeVisible()
    await expect(connection(page).getByText('去待確認')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await navigate(page, 'work')
    await villager(page, 1).click()
    await expect(passport(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(villager(page, 1)).toBeFocused()
    await expect(retired(page)).toHaveCount(0)
  })
}

test('學生直記只播報原筆一次，換成老師畫面不播報', async ({ page }) => {
  await page.clock.setFixedTime(fixedTime)
  await skipDefaultDemoTasks(page)
  await open(page, 'work')
  await seedWork(page)
  await page.evaluate(() => window.__pptTest.studentMode.enter())
  const screen = page.locator('.ppt-student-mode')
  const live = screen.getByRole('status')
  await expect(live).toBeEmpty()
  await live.evaluate(node => {
    window.studentMessages = []
    new MutationObserver(() => { if (node.textContent) window.studentMessages.push(node.textContent) })
      .observe(node, { childList: true, subtree: true })
  })
  await screen.locator('[data-seat="1"]').click()
  await expect(live).toHaveText('1 測試01 缺交，待送')
  await screen.getByRole('radio', { name: 'A 小隊', exact: true }).check()
  await expect(live).toBeEmpty()
  expect(await page.evaluate(() => window.studentMessages)).toEqual(['1 測試01 缺交，待送'])
  await page.evaluate(() => window.__pptTest.studentMode.leave())
  await expect(live).toHaveCount(0)
  await expect(retired(page)).toHaveCount(0)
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

for (const [width, height, columns, scrollbar = 0] of [[1180, 820, 4], [1180, 820, 4, 17], [1440, 900, 4]]) {
  test(`工作頁 ${width} 捲軸 ${scrollbar}：25 人、3 作業 3 公告，月曆開關不移動三個定位點`, async ({ page }, info) => {
    await page.clock.setFixedTime(fixedTime)
    await skipDefaultDemoTasks(page)
    await open(page, 'work', width, height, scrollbar)
    await seedWork(page)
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
    expect(initial.firstCard.width).toBeGreaterThanOrEqual(104)
    expect(initial.firstCard.width).toBeLessThanOrEqual(112)
    expect(initial.firstCard.y).toBeLessThanOrEqual(293)

    const calendar = page.getByRole('button', { name: /[展收][開起]月曆/ })
    const metrics = { initial }
    await calendar.click()
    await expect(page.getByRole('dialog', { name: '月曆' })).toBeVisible()
    metrics.calendarOpen = await measure()
    await page.screenshot({ path: info.outputPath('月曆浮層.png') })
    await calendar.click()
    metrics.closed = await measure()
    await expect(retired(page)).toHaveCount(0)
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
    await expect(page.locator(name === 'work' ? '.ppt-work-topbar time' : '.ppt-band time')).toBeVisible()
    await page.evaluate(() => window.__pptTest.shell.setSyncInputs({ offline: false }))
    await expect(status(page)).toHaveAccessibleName('待送 128')
    await page.evaluate(() => window.__pptTest.demoClass.createNeedsAttention(128))
    await expect(status(page)).toHaveAccessibleName('要處理 128')
    await expect(retired(page)).toHaveCount(0)
    await expect(ready(page)).toHaveAttribute('title', '測試用的八字班名')
    const geometry = await page.evaluate(() => {
      const box = selector => document.querySelector(selector)?.getBoundingClientRect().toJSON()
      return {
        viewport: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
        band: box('.ppt-work-topbar, .ppt-band'), card: box('.ppt-work-topbar__card, .ppt-band-card'), title: box('.ppt-class-name'),
        sync: box('.ppt-work-topbar__status [data-sync-kind], .ppt-map-topbar [data-sync-kind]'), date: box('.ppt-work-topbar time, .ppt-band time'),
        nav: box('.ppt-work-topbar__nav, .ppt-map-topbar__actions'), island: box('.ppt-work-topbar__island'),
      }
    })
    expect(geometry.scrollWidth).toBe(width)
    expect(geometry.sync.width).toBeGreaterThan(0)
    expect(Boolean(geometry.date)).toBe(true)
    if (name === 'work') {
      expect(geometry.sync.x).toBeGreaterThanOrEqual(geometry.card.right)
      expect(geometry.sync.right).toBeLessThanOrEqual(geometry.nav.x)
      expect(geometry.nav.y + geometry.nav.height / 2).toBeCloseTo(geometry.card.y + geometry.card.height / 2, 0)
    } else {
      expect(geometry.nav.y).toBe(geometry.card.y)
    }
    await status(page).focus()
    await page.keyboard.press('Enter')
    await expect(connection(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(status(page)).toBeFocused()
    await page.screenshot({ path: info.outputPath('長班名與要處理128.png') })
    await evidence(info, '長班名頁首', geometry)
  })
}


test('換班、離班、登出會關閉班級面板，PIN 視窗沒有頁首通知', async ({ page }) => {
  await open(page, 'work')
  await seedDeliveryIssue(page)
  await deliveryDetails(page).click()
  await expect(connection(page)).toBeVisible()
  await page.evaluate(() => window.__pptTest.shell.switchClass())
  await expect(connection(page)).toHaveCount(0)
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await navigate(page, 'work')
  await saveTestPin(page)
  await pinHeader(page).getByRole('button', { name: '已解鎖', exact: true }).click()
  await revealWorkFunctions(page)
  await pinHeader(page).getByRole('button', { name: '村莊設定', exact: true }).click()
  await expect(pinPrompt(page)).toBeVisible()
  await expect(retired(page)).toHaveCount(0)
  await expect(page.locator('.ppt-shell')).toHaveAttribute('inert', '')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '返回列表', exact: true }).click()
  await expect(connection(page)).toHaveCount(0)
  await page.evaluate(() => window.__pptTest.shell.signOut())
  await expect(passport(page)).toHaveCount(0)
  await expect(retired(page)).toHaveCount(0)
})

test('390：待送長班名、面板內捲及最後一列，示範零外送', async ({ page }, info) => {
  const requests = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.includes('/api/')) requests.push(request.url())
  })
  await open(page, 'work', 390, 844)
  await page.evaluate(() => window.__pptTest.mapPage.renameClass('有一個很長而且需要省略的班級名稱'))
  await seedWaitingConnection(page, 20)
  await status(page).click()
  const dialog = connection(page)
  const rows = dialog.locator('tbody tr')
  await expect(rows).toHaveCount(20)
  await rows.last().scrollIntoViewIfNeeded()
  await expect(rows.last().getByRole('button', { name: '放棄' })).toBeInViewport()
  expect(await page.locator('html').evaluate(node => node.scrollWidth)).toBe(390)
  await evidence(info, '窄版最後一列', await rows.last().boundingBox())
  expect(requests).toEqual([])
})

for (const kind of ['changed', 'replaced']) {
  test(`右下命中 ${kind}：村民卡能開啟正確護照且由原卡還焦`, async ({ page }) => {
    await page.clock.setFixedTime(fixedTime)
    await skipDefaultDemoTasks(page)
    await open(page, 'work')
    await seedWork(page)
    const card = villager(page, kind === 'changed' ? 1 : 2)
    const box = await card.boundingBox()
    await page.mouse.click(box.x + box.width - 14, box.y + box.height - 14)
    await expect(passport(page)).toContainText(kind === 'changed' ? '測試01' : '測試02')
    await expect(passport(page)).toContainText('測試作業1')
    await page.keyboard.press('Escape')
    await expect(card).toBeFocused()
  })
}

for (const pending of [0, 1]) {
  test(`佇列隔離 ${pending} 筆：連線與護照開關不改佇列，明確點收才新增`, async ({ page }) => {
    await page.clock.setFixedTime(fixedTime)
    await skipDefaultDemoTasks(page)
    await open(page, 'work')
    await seedWork(page)
    if (pending) await seedWaitingConnection(page, pending)
    else await seedDeliveryIssue(page)
    const inspect = () => page.evaluate(() => window.__pptTest.shell.snapshot())
    const before = (await inspect()).records
    await status(page).click()
    await page.keyboard.press('Escape')
    await navigate(page, 'map')
    await status(page).click()
    await page.keyboard.press('Escape')
    await navigate(page, 'work')
    await villager(page, 1).click()
    await expect(passport(page)).toBeVisible()
    expect((await inspect()).records).toEqual(before)
    await passport(page).locator('[data-task-id] [data-ppt-status="missing"]').first().click()
    await expect.poll(async () => (await inspect()).records.length).toBe(before.length + 1)
    await expect(retired(page)).toHaveCount(0)
  })
}
