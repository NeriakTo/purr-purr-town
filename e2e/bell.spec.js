import { expect, test } from '@playwright/test'
import { studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

const trigger = page => page.locator('[data-ppt-bell-slot] > .ppt-bell__trigger')
const panel = page => page.getByRole('region', { name: '通知', exact: true })
const status = page => page.locator('.ppt-band [data-sync-kind]')
const ready = page => page.locator('.ppt-class-name')

async function navigate(page, name) {
  await page.evaluate(name => window.__pptTest.shell.navigate(name), name)
  await expect(page.locator('[data-page="' + name + '"]')).toBeVisible()
}

async function open(page, name, width = 1180, height = 820) {
  await page.setViewportSize({ width, height })
  await page.goto('./?demo=1')
  await expect(ready(page)).toHaveText('測試班')
  await expect(status(page)).toBeVisible()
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
      const seen = []
      for (const [student, badge] of [[0, ''], [2, '2'], [100, '99+']]) {
        await seed(page, { student })
        await expect(trigger(page)).toHaveAccessibleName(student ? `通知，${student} 件要處理` : '通知，目前沒有要處理的事')
        await expect(trigger(page)).toHaveText(badge)
        const button = await trigger(page).boundingBox()
        const sync = await status(page).boundingBox()
        expect([button.width, button.height, button.x - sync.x - sync.width, button.y - sync.y]).toEqual([44, 44, 6, 0])
        const date = name === 'map' ? page.locator('.ppt-map-topbar time') : page.locator('.ppt-journal time')
        await expect(date).toBeVisible()
        if (name === 'work') await expect(page.locator('.ppt-work-topbar__nav > button')).toHaveCount(11)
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
      await info.attach('頁首與鈴鐺量測', { body: JSON.stringify(seen, null, 2), contentType: 'application/json' })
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
    await expect(page.getByRole('dialog', { name: '重新登入' })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath(name + '-offline.png') })
  })
}

test('播報節點先存在，新事件逐條更新且在兩頁維持同一節點', async ({ page }, info) => {
  await open(page, 'work')
  const live = page.locator('.ppt-bell__live')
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
  await info.attach('播報 DOM 與 Chromium 可及樹', { body: JSON.stringify({
    messages: await page.evaluate(() => window.bellSpoken), liveNode,
  }, null, 2), contentType: 'application/json' })
})
