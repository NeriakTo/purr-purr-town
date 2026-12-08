import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { pinHeader, pinPrompt, saveTestPin } from './pin-fixture.js'
import { DEMO_ROWS, DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'

const shots = process.env.PPT_GADGETS_SCREENSHOTS
const startTime = new Date('2026-11-15T01:00:00Z')
const roster = DEMO_ROWS.filter(row => row.entity === 'student')
const SCREEN_TEXT = new Set([
  '課堂法寶', '×', '關閉', '專注時鐘', '幸運抽籤',
  '專注中...', '暫停中', '自訂', '分', '秒', '設定', '開始', '暫停', '重設',
  '時間到！', '好的', '抽籤中...', '幸運兒', '抽取人數', '−', '＋', '少抽一位', '多抽一位',
  '開始抽籤', '目前沒有可抽籤的村民。',
  ...[1, 3, 5, 10].flatMap(minute => [`${minute} 分鐘`, `設成 ${minute} 分鐘並開始`]),
])
const classTwo = { ...DEMO_SCOPE, classId: '00000000-0000-4000-8000-00000000c002' }
const workEntry = page => page.locator('.ppt-work-topbar').getByRole('button', { name: '課堂法寶' })
const moreFunctions = page => pinHeader(page).getByRole('button', { name: '更多功能', exact: true })
const dialogOf = page => page.getByRole('dialog', { name: '課堂法寶' })
const time = page => page.locator('.ppt-gadgets__time')
const alert = page => page.getByRole('alertdialog', { name: '時間到！' })
const announcement = page => page.locator('.ppt-gadgets__announcement')
const winnerList = page => page.locator('.ppt-gadgets__winners li')
const reel = page => page.locator('.ppt-gadgets__reel')
const button = (page, name) => dialogOf(page).getByRole('button', { name, exact: true })
const field = (page, name) => dialogOf(page).getByRole('spinbutton', { name, exact: true })
const tab = (page, name) => dialogOf(page).getByRole('tab', { name, exact: true })

test.use({ timezoneId: 'Asia/Taipei', viewport: { width: 1180, height: 820 } })

async function enter(page, view = 'work', { fakeClock = true, path = './' } = {}) {
  if (fakeClock) {
    await page.clock.install({ time: startTime })
    await page.clock.pauseAt(new Date(+startTime + 1000))
  }
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(path)
  await page.locator('.ppt-app[data-app-status="ready"]').waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.shell))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  if (view === 'work') {
    await page.evaluate(() => window.__pptTest.shell.navigate('work'))
    await revealWorkFunctions(page)
    await expect(workEntry(page)).toBeVisible()
  }
  return errors
}

async function openWork(page) {
  await revealWorkFunctions(page)
  await workEntry(page).click()
  await expect(dialogOf(page)).toBeVisible()
  await expect(time(page)).toHaveText('00:00')
}

async function replaceStudents(page, rows, options) {
  await page.evaluate(({ rows, options }) => window.__pptTest.gadgets.replaceStudents(rows, options), { rows, options })
}

async function openDraw(page, maximum) {
  await tab(page, '幸運抽籤').click()
  if (maximum !== undefined) await expect(field(page, '抽取人數')).toHaveAttribute('max', String(maximum))
}

async function customTime(page, minutes, seconds) {
  await field(page, '分').fill(String(minutes))
  await field(page, '秒').fill(String(seconds))
  await button(page, '設定').click()
}

async function randomOrder(page) {
  await page.evaluate(() => { Math.random = () => 0 })
}

async function shot(page, name) {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await Promise.all([
    page.evaluate(() => document.fonts.ready),
    page.locator('.ppt-gadgets img:visible').evaluateAll(images => Promise.all(images.map(image => image.decode()))),
  ])
  await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled', caret: 'hide' })
}

async function measure(page) {
  return dialogOf(page).evaluate(async panel => {
    await Promise.all(panel.getAnimations().map(animation => animation.finished))
    const content = panel.querySelector('.ppt-gadgets__scroll')
    const body = panel.querySelector('.ppt-dialog__body')
    const bounds = element => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    const visible = element => element.getClientRects().length > 0
    return {
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      backdrop: { ...bounds(panel.parentElement), available: panel.parentElement.clientWidth - 32 },
      panel: bounds(panel),
      overflow: {
        document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        panel: panel.scrollWidth - panel.clientWidth,
        body: body.scrollWidth - body.clientWidth,
        content: content.scrollWidth - content.clientWidth,
      },
      scroll: {
        document: getComputedStyle(document.body).overflow,
        shell: getComputedStyle(body).overflow,
        content: getComputedStyle(content).overflow,
        client: content.clientHeight,
        gutter: Math.round(content.getBoundingClientRect().width - content.clientWidth),
        total: content.scrollHeight,
        top: content.scrollTop,
      },
      controls: [...panel.querySelectorAll('button, input, [role="tab"]')].filter(visible)
        .map(element => ({ label: element.getAttribute('aria-label') ?? element.labels?.[0]?.textContent ?? element.textContent.trim(), ...bounds(element) })),
      text: [...new Set([...panel.querySelectorAll('*')].filter(visible).flatMap(element => [
        [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim(),
        element.getAttribute('aria-label'), element.getAttribute('title'),
      ]).filter(Boolean))],
      features: Object.fromEntries(['.ppt-gadgets__ring', '.ppt-gadgets__presets', '.ppt-gadgets__reel', '.ppt-gadgets__avatar', '.ppt-gadgets__overlay']
        .map(selector => [selector, panel.querySelector(selector)]).filter(([, element]) => element && visible(element))
        .map(([selector, element]) => [selector, bounds(element)])),
    }
  })
}

async function record(testInfo, name, data) {
  const json = JSON.stringify(data, null, 2)
  await testInfo.attach(name, { body: json, contentType: 'application/json' })
  if (shots) {
    const evidence = join(shots, '..', 'evidence')
    await mkdir(evidence, { recursive: true })
    await writeFile(join(evidence, name + '.json'), json + '\n')
  }
}

const entryCases = [
  { width: 1180, view: 'work', label: '工作頁首', opener: workEntry },
  ...[1180, 1440].map(width => ({ width, view: 'map', label: '地圖建築', opener: page => page.locator('.ppt-map-area').getByRole('button', { name: '課堂法寶' }) })),
  ...[1180, 390].map(width => ({ width, view: 'map', label: '地圖清單', opener: page => page.locator('.ppt-map-list').getByRole('button', { name: '課堂法寶' }) })),
]

for (const { width, view, label, opener } of entryCases) {
  test(`入口 ${label} ${width}：滑鼠、Enter、空白鍵，同一堆疊並還焦`, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 })
    const errors = await enter(page, view)
    const entry = opener(page)
    const dialog = dialogOf(page)
    const url = page.url()
    for (const how of ['滑鼠', 'Enter', 'Space']) {
      if (view === 'work') await revealWorkFunctions(page)
      if (how === '滑鼠') await entry.click()
      else await entry.press(how)
      await expect(dialog).toBeFocused()
      await expect(tab(page, '專注時鐘')).toHaveAttribute('aria-selected', 'true')
      const stack = await page.evaluate(() => window.__pptTest.gadgets.stack())
      expect(stack).toEqual([{ id: await dialog.getAttribute('data-ppt-dialog'), key: 'function:tools' }])
      expect(await page.evaluate(() => window.__pptTest.shell.openFunction('tools'))).toBe(stack[0].id)
      await expect(dialog).toHaveCount(1)
      await expect(page.locator('section.ppt-page')).toHaveAttribute('data-page', view)
      expect(page.url()).toBe(url)
      if (how === '滑鼠') await button(page, '關閉').click()
      else await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(view === 'work' ? moreFunctions(page) : entry).toBeFocused()
    }
    expect(errors).toEqual([])
  })
}

test('開啟者卸載時還焦到目前頁面，PIN 關閉後回到受保護入口', async ({ page }) => {
  await enter(page, 'work', { path: './?demo=1' })
  await openWork(page)
  await page.evaluate(() => window.__pptTest.shell.navigate('map'))
  await expect(page.locator('.ppt-work-topbar')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('.ppt-page[data-page="map"]')).toBeFocused()

  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await saveTestPin(page)
  await pinHeader(page).getByRole('button', { name: '已解鎖', exact: true }).click()
  const settings = pinHeader(page).getByRole('button', { name: '村莊設定', exact: true })
  await revealWorkFunctions(page)
  await settings.click()
  await expect(pinPrompt(page)).toBeVisible()
  await expect(dialogOf(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(moreFunctions(page)).toBeFocused()
})

test('1180 六態：實際操作取得平常、倒數中、時間到、等待、抽到與空名單', async ({ page }, testInfo) => {
  await enter(page)
  await randomOrder(page)
  await openWork(page)
  const measures = {}
  measures.timer = await measure(page)
  await shot(page, '3-3-課堂法寶-1180')
  await button(page, '開始').click()
  await page.clock.fastForward(45_000)
  await expect(time(page)).toHaveText('02:15')
  measures.running = await measure(page)
  await shot(page, '3-3-課堂法寶-1180-倒數中')
  await page.clock.fastForward(135_000)
  await expect(alert(page)).toBeVisible()
  measures.timeUp = await measure(page)
  await shot(page, '3-3-課堂法寶-1180-時間到')
  await alert(page).getByRole('button', { name: '好的' }).click()
  await openDraw(page, 25)
  await expect(reel(page)).not.toContainText('等待抽籤')
  measures.draw = await measure(page)
  await shot(page, '3-3-課堂法寶-1180-抽籤')
  await field(page, '抽取人數').fill('3')
  await button(page, '開始抽籤').click()
  await page.clock.runFor(3000)
  await expect(winnerList(page)).toHaveCount(3)
  await expect(winnerList(page)).toHaveText(roster.slice(0, 3).map(row => row.value.name))
  measures.won = await measure(page)
  await shot(page, '3-3-課堂法寶-1180-抽到')
  await button(page, '關閉').click()
  await replaceStudents(page, [])
  await openWork(page)
  await openDraw(page)
  await expect(dialogOf(page)).toContainText('目前沒有可抽籤的村民。')
  await expect(reel(page).locator('svg')).toHaveCount(1)
  measures.empty = await measure(page)
  await shot(page, '3-3-課堂法寶-1180-沒有村民')
  const names = roster.map(row => row.value.name)
  for (const [state, metrics] of Object.entries(measures)) {
    const unexpected = metrics.text.filter(text =>
      !SCREEN_TEXT.has(text) && !names.includes(text) && !/^\d{2}:\d{2}$/.test(text)
      && !(state === 'won' && text === `幸運兒，${names.slice(0, 3).join('、')}`))
    expect(unexpected, state).toEqual([])
  }
  await record(testInfo, 'states-1180', measures)
})

for (const [width, height, panelWidth] of [[1440, 900, 768], [1180, 820, 768], [1024, 768, 992], [390, 844, 358]]) {
  test(`四寬實量 ${width}×${height}：M 級、固定高、觸控區及多結果內捲`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height })
    await enter(page)
    const long = { ...roster[0], value: { ...roster[0].value, name: '測試超長村民名稱'.repeat(5) } }
    await replaceStudents(page, [long, ...roster.slice(1)])
    await openWork(page)
    const clock = await measure(page)
    await openDraw(page, 25)
    await field(page, '抽取人數').fill('25')
    await button(page, '開始抽籤').click()
    await page.clock.runFor(3000)
    await expect(winnerList(page)).toHaveCount(25)
    // 截取最滿狀態的首屏，另量捲到最後的控制區。
    const draw = await measure(page)
    if (width !== 1180) await shot(page, `課堂法寶-${width}-多人結果`)
    for (const metrics of [clock, draw]) {
      expect(metrics.panel.width).toBe(panelWidth)
      expect(metrics.panel.height).toBeCloseTo(height * 0.85, 0)
      expect(Object.values(metrics.overflow)).toEqual([0, 0, 0, 0])
      expect(metrics.scroll.document).toBe('hidden')
      expect(metrics.scroll.shell).toBe('hidden')
      for (const control of metrics.controls) {
        expect(control.width, control.label).toBeGreaterThanOrEqual(44)
        expect(control.height, control.label).toBeGreaterThanOrEqual(44)
        if (['開始', '重設', '開始抽籤'].includes(control.label)) {
          expect(control.width, control.label).toBeGreaterThanOrEqual(96)
          expect(control.height, control.label).toBeGreaterThanOrEqual(52)
        }
      }
    }
    expect(draw.panel).toEqual(clock.panel)
    expect(draw.scroll.total).toBeGreaterThan(draw.scroll.client)
    const start = button(page, '開始抽籤')
    await start.focus()
    await expect(start).toBeInViewport()
    await expect(start).toBeFocused()
    const scrolled = await measure(page)
    expect(scrolled.scroll.top).toBeGreaterThan(0)
    let reservedScrollbar
    if (width === 390) {
      await shot(page, '課堂法寶-390-多人結果捲到底')
      await page.addStyleTag({ content: '.ppt-gadgets__scroll { scrollbar-gutter: stable; } .ppt-gadgets__scroll::-webkit-scrollbar { width: 15px; }' })
      reservedScrollbar = await measure(page)
      expect(reservedScrollbar.overflow.content).toBe(0)
      await expect(start).toBeInViewport()
    }
    await start.click()
    await expect(button(page, '抽籤中...')).toBeDisabled()
    await record(testInfo, `layout-${width}`, { clock, draw, scrolled, reservedScrollbar })
  })
}

test('四個快選、初值、自訂解析、暫停續跑、重設及背景校正', async ({ page }) => {
  await enter(page)
  await openWork(page)
  await expect(field(page, '分')).toHaveValue('0')
  await expect(field(page, '秒')).toHaveValue('0')
  await button(page, '設定').click()
  await expect(time(page)).toHaveText('00:00')

  for (const minute of [1, 3, 5, 10]) {
    await button(page, `${minute} 分鐘`).click()
    await expect(time(page)).toHaveText(`${String(minute).padStart(2, '0')}:00`)
    await expect(button(page, '暫停')).toBeVisible()
  }
  await customTime(page, 99, 59)
  await expect(time(page)).toHaveText('99:59')
  await expect(button(page, '開始')).toBeVisible()
  await customTime(page, 100, 61)
  await expect(time(page)).toHaveText('101:01')
  await customTime(page, '', 5.8)
  await expect(time(page)).toHaveText('00:05')
  await button(page, '開始').click()
  await customTime(page, -1, 59)
  await expect(button(page, '暫停')).toBeVisible()
  await page.clock.runFor(1000)
  await button(page, '暫停').click()
  await expect(time(page)).toHaveText('00:04')
  await page.clock.fastForward(45_000)
  await expect(time(page)).toHaveText('00:04')
  await button(page, '開始').click()
  await expect(time(page)).toHaveText('00:04')
  await page.clock.runFor(1000)
  await expect(time(page)).toHaveText('00:03')
  await button(page, '重設').click()
  await expect(time(page)).toHaveText('00:00')
  await button(page, '開始').click()
  await expect(time(page)).toHaveText('00:04')
  await tab(page, '幸運抽籤').click()
  await tab(page, '專注時鐘').click()
  await expect(field(page, '分')).toHaveValue('-1')

  await button(page, '3 分鐘').click()
  await page.clock.setSystemTime(await page.evaluate(() => Date.now() + 45_000))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(time(page)).toHaveText('02:15')
  await page.keyboard.press('Escape')
  await page.clock.fastForward(180_000)
  await openWork(page)
  await expect(alert(page)).toHaveCount(0)
  await expect(field(page, '分')).toHaveValue('0')
  await button(page, '開始').click()
  await expect(time(page)).toHaveText('03:00')
})

async function audioProbe(page, blocked = false) {
  await page.addInitScript(block => {
    window.__gadgetsAudio = { started: [], closed: 0 }
    const NativeAudio = window.AudioContext
    window.AudioContext = class extends NativeAudio {
      get state() { return block ? 'suspended' : super.state }
      resume() {
        if (block) return Promise.reject(new Error('測試封鎖音訊'))
        return super.resume()
      }
      createOscillator() {
        const oscillator = super.createOscillator()
        const start = oscillator.start.bind(oscillator)
        oscillator.start = when => {
          window.__gadgetsAudio.started.push(oscillator.frequency.value)
          return start(when)
        }
        return oscillator
      }
      close() {
        window.__gadgetsAudio.closed++
        return super.close()
      }
    }
  }, blocked)
}

test('實時短倒數：抽籤分頁到期、五音只響一輪、按 Enter 確認後能再開始', async ({ page }, testInfo) => {
  await audioProbe(page)
  const errors = await enter(page, 'work', { fakeClock: false })
  await openWork(page)
  await customTime(page, 0, 1)
  await button(page, '開始').click()
  await openDraw(page, 25)
  await expect(alert(page)).toBeVisible({ timeout: 3000 })
  const confirm = alert(page).getByRole('button', { name: '好的' })
  await expect(confirm).toBeFocused()
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    await expect(confirm).toBeFocused()
  }
  expect((await alert(page).ariaSnapshot()).match(/時間到！/g)).toHaveLength(1)
  await record(testInfo, 'clock-ax', { snapshot: await alert(page).ariaSnapshot() })
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('pageshow'))
  })
  const audio = await page.evaluate(() => window.__gadgetsAudio)
  expect(audio.started).toEqual([523.25, 659.25, 783.99, 1046.5, 1318.5].map(Math.fround))
  await confirm.press('Enter')
  await expect(alert(page)).toHaveCount(0)
  await expect(tab(page, '幸運抽籤')).toBeFocused()
  await tab(page, '專注時鐘').click()
  await expect(time(page)).toHaveText('00:00')
  await button(page, '開始').click()
  await expect(button(page, '暫停')).toBeVisible()
  await button(page, '關閉').click()
  expect(await page.evaluate(() => window.__gadgetsAudio.closed)).toBe(1)
  expect(errors).toEqual([])
})

test('鍵盤循環、方向鍵分頁、Esc 逐層、空白確認及音訊封鎖退路', async ({ page }) => {
  await audioProbe(page, true)
  await enter(page)
  await openWork(page)
  const dialog = dialogOf(page)
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let index = 0; index < 12; index++) {
      await page.keyboard.press(key)
      const focus = await dialog.evaluate(element => {
        const active = document.activeElement
        return [element.contains(active), Boolean(active.closest('[hidden]')), active.textContent.trim()]
      })
      expect(focus.slice(0, 2)).toEqual([true, false])
      expect(focus[2]).not.toBe('幸運抽籤')
    }
  }
  await tab(page, '專注時鐘').press('ArrowRight')
  await expect(tab(page, '幸運抽籤')).toBeFocused()
  await expect(tab(page, '幸運抽籤')).toHaveAttribute('aria-selected', 'true')
  await tab(page, '幸運抽籤').press('Home')
  await expect(tab(page, '專注時鐘')).toBeFocused()
  await customTime(page, 0, 1)
  await button(page, '開始').press('Space')
  await page.clock.fastForward(1000)
  await expect(alert(page).getByRole('button', { name: '好的' })).toBeFocused()
  expect(await page.evaluate(() => window.__gadgetsAudio.started)).toEqual([])
  await page.keyboard.down('Escape')
  await page.keyboard.down('Escape')
  await page.keyboard.up('Escape')
  await expect(alert(page)).toHaveCount(0)
  await expect(button(page, '開始')).toBeFocused()
  await button(page, '開始').press('Enter')
  await page.clock.fastForward(1000)
  await alert(page).getByRole('button', { name: '好的' }).press('Space')
  await expect(alert(page)).toHaveCount(0)
  await expect(button(page, '開始')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(moreFunctions(page)).toBeFocused()
})

function candidate(index, status, name = roster[index].value.name) {
  const row = roster[index]
  return { ...row, value: { ...row.value, enrollment_status: status, name } }
}

test('同班名單快照：在家自學、轉出、封存及同名不同 ID，縮班後下一輪採新上限', async ({ page }, testInfo) => {
  const errors = await enter(page)
  const students = [
    candidate(0, 'home_study', '測試同名'),
    candidate(1, 'enrolled', '測試同名'),
    candidate(2, 'enrolled'),
  ]
  await replaceStudents(page, [...students, candidate(3, 'transferred'), candidate(4, 'archived')])
  await replaceStudents(page, [candidate(5, 'enrolled')], { scope: classTwo })
  await randomOrder(page)
  await openWork(page)
  await openDraw(page, 3)
  await expect(field(page, '抽取人數')).toHaveValue('1')
  await button(page, '多抽一位').click()
  await expect(field(page, '抽取人數')).toHaveValue('2')
  await button(page, '少抽一位').click()
  await expect(field(page, '抽取人數')).toHaveValue('1')
  await field(page, '抽取人數').fill('0')
  await expect(field(page, '抽取人數')).toHaveValue('1')
  await field(page, '抽取人數').fill('3')
  await button(page, '開始抽籤').click()

  const reelImage = reel(page).locator('img')
  const first = await reelImage.getAttribute('src')
  await page.clock.runFor(80)
  const next = await reelImage.getAttribute('src')
  expect(next).not.toBe(first)
  await expect(announcement(page)).toHaveText('')
  await expect(field(page, '抽取人數')).toBeDisabled()
  await expect(button(page, '少抽一位')).toBeDisabled()
  await expect(button(page, '多抽一位')).toBeDisabled()
  await expect(button(page, '抽籤中...')).toBeDisabled()
  await replaceStudents(page, students.slice(0, 1))
  await tab(page, '專注時鐘').click()
  await page.clock.runFor(2919)
  await expect(announcement(page)).toHaveText('')
  await page.clock.runFor(1)
  const winnerNames = '幸運兒，測試同名、測試同名、測試03'
  await expect(announcement(page)).toHaveText(winnerNames)

  const mutations = await announcement(page).evaluate(element => {
    window.__drawAnnouncements = []
    new MutationObserver(() => window.__drawAnnouncements.push(element.textContent))
      .observe(element, { childList: true, characterData: true, subtree: true })
    return window.__drawAnnouncements
  })
  expect(mutations).toEqual([])
  await tab(page, '幸運抽籤').click()
  await expect(winnerList(page)).toHaveText(students.map(row => row.value.name))
  const ids = await winnerList(page).evaluateAll(items => items.map(item => item.dataset.studentId))
  expect(ids).toEqual(students.map(row => row.key.student_id))
  expect(new Set(ids).size).toBe(3)
  await expect(winnerList(page).locator('img')).toHaveCount(3)
  await expect(field(page, '抽取人數')).toHaveValue('1')
  await expect(field(page, '抽取人數')).toHaveAttribute('max', '1')
  const liveAX = await announcement(page).ariaSnapshot()
  expect(liveAX).toContain(winnerNames)
  await record(testInfo, 'draw-ax', { snapshot: liveAX, ids, reel: [first, next] })
  await tab(page, '專注時鐘').click()
  await tab(page, '幸運抽籤').click()
  expect(await page.evaluate(() => window.__drawAnnouncements)).toEqual([])
  await button(page, '開始抽籤').click()
  await page.clock.runFor(3000)
  await expect(winnerList(page)).toHaveText(['測試同名'])
  expect(await page.evaluate(() => window.__drawAnnouncements)).toEqual(['', '幸運兒，測試同名'])
  expect(errors).toEqual([])
})

test('讀取中與已確認空班分開，村民讀取失敗只影響視窗並可關閉', async ({ page }) => {
  await enter(page)
  await replaceStudents(page, [])
  await page.evaluate(() => {
    const original = IDBIndex.prototype.getAll
    window.__gadgetsRead = { fail: false, release: null }
    IDBIndex.prototype.getAll = function (query, count) {
      if (this.name !== 'byClassEntity' || query?.[2] !== 'student') return original.call(this, query, count)
      if (window.__gadgetsRead.fail) throw new Error('測試村民讀取失敗')
      const request = original.call(this, query, count)
      return {
        get result() { return request.result },
        get error() { return request.error },
        addEventListener(type, listener, options) {
          const handler = type === 'success' ? () => { window.__gadgetsRead.release = listener } : listener
          request.addEventListener(type, handler, options)
        },
      }
    }
  })
  await openWork(page)
  await openDraw(page)
  await expect(field(page, '抽取人數')).toBeDisabled()
  await expect(button(page, '少抽一位')).toBeDisabled()
  await expect(button(page, '多抽一位')).toBeDisabled()
  await expect(button(page, '開始抽籤')).toBeDisabled()
  await expect(dialogOf(page)).not.toContainText('目前沒有可抽籤的村民。')
  await expect(reel(page).locator('svg')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => typeof window.__gadgetsRead.release)).toBe('function')
  await page.evaluate(() => window.__gadgetsRead.release())
  await expect(dialogOf(page)).toContainText('目前沒有可抽籤的村民。')
  await expect(reel(page).locator('svg')).toHaveCount(1)
  await button(page, '關閉').click()
  await page.evaluate(() => { window.__gadgetsRead.fail = true })
  await revealWorkFunctions(page)
  await workEntry(page).click()
  await expect(dialogOf(page).getByRole('alert')).toHaveText('讀不到這台裝置上的資料，請重新整理頁面')
  await expect(page.locator('.ppt-page .ppt-read-error')).toHaveCount(0)
  await button(page, '關閉').click()
  await expect(moreFunctions(page)).toBeFocused()
})

test('關窗、切班、離班會清空計時、音訊與抽籤，另一班只顯示自己的候選', async ({ page }) => {
  await audioProbe(page)
  await enter(page)
  await replaceStudents(page, [roster[24]], { scope: classTwo })
  await openWork(page)
  await customTime(page, 0, 1)
  await button(page, '開始').click()
  await openDraw(page, 25)
  await button(page, '開始抽籤').click()
  await button(page, '關閉').click()
  await page.clock.fastForward(3500)
  await openWork(page)
  await openDraw(page, 25)
  await expect(announcement(page)).toHaveText('')
  await expect(reel(page)).not.toContainText('等待抽籤')
  await tab(page, '專注時鐘').click()
  await button(page, '1 分鐘').click()
  await openDraw(page, 25)
  await button(page, '開始抽籤').click()

  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), classTwo)
  await expect(dialogOf(page)).toHaveCount(0)
  await expect(page.locator('.ppt-page[data-page="work"]')).toBeFocused()
  await page.clock.fastForward(60_000)
  expect(await page.evaluate(() => window.__gadgetsAudio)).toEqual({ started: [], closed: 2 })

  await openWork(page)
  await openDraw(page, 1)
  await expect(field(page, '抽取人數')).toHaveValue('1')
  await button(page, '開始抽籤').click()
  await page.clock.runFor(3000)
  await expect(winnerList(page)).toHaveText(['測試25'])
  await page.evaluate(() => window.__pptTest.shell.openFunction('back-to-list'))
  await expect(dialogOf(page)).toHaveCount(0)
  await expect(page.locator('main.ppt-pages')).toBeFocused()
  expect(await page.evaluate(() => window.__pptTest.shell.openFunction('tools'))).toBeNull()
})

for (const reducedMotion of ['no-preference', 'reduce']) {
  test.describe(`動態偏好 ${reducedMotion}`, () => {
    test.use({ reducedMotion })
    test('結果與倒數相同，減少動態時停止輪替', async ({ page }, testInfo) => {
      await enter(page)
      await randomOrder(page)
      await openWork(page)
      await button(page, '1 分鐘').click()
      await openDraw(page, 25)
      await field(page, '抽取人數').fill('3')
      await button(page, '開始抽籤').click()
      const first = await reel(page).locator('img').getAttribute('src')
      await page.clock.runFor(80)
      const second = await reel(page).locator('img').getAttribute('src')
      expect(second === first).toBe(reducedMotion === 'reduce')
      await page.clock.runFor(2920)
      await expect(winnerList(page)).toHaveText(['測試01', '測試02', '測試03'])
      await tab(page, '專注時鐘').click()
      await expect(time(page)).toHaveText('00:57')
      await record(testInfo, `motion-${reducedMotion}`, { first, second, winners: await winnerList(page).allTextContents(), timer: await time(page).innerText() })
    })
  })
}

for (const deviceScaleFactor of [1, 2]) {
  test.describe(`頭像 DPR ${deviceScaleFactor}`, () => {
    test.use({ deviceScaleFactor })
    test('等待 96、抽到 64，實際載入相同 80px 原圖', async ({ page }, testInfo) => {
      await enter(page)
      await randomOrder(page)
      await openWork(page)
      await openDraw(page, 25)
      const imageInfo = locator => locator.evaluate(image => ({
        src: image.currentSrc,
        natural: [image.naturalWidth, image.naturalHeight],
        css: [image.clientWidth, image.clientHeight],
        dpr: devicePixelRatio,
      }))
      const waitingImage = reel(page).locator('img')
      await waitingImage.evaluate(image => image.decode())
      const waiting = await imageInfo(waitingImage)
      expect(waiting).toMatchObject({ natural: [80, 80], css: [96, 96], dpr: deviceScaleFactor })

      await field(page, '抽取人數').fill('3')
      await button(page, '開始抽籤').click()
      await page.clock.runFor(3000)
      await expect(winnerList(page)).toHaveCount(3)
      const images = await winnerList(page).locator('img').all()
      const winners = await Promise.all(images.map(async image => {
        await image.evaluate(element => element.decode())
        return imageInfo(image)
      }))
      for (const winner of winners) expect(winner).toMatchObject({ natural: [80, 80], css: [64, 64], dpr: deviceScaleFactor })
      expect(winners[0].src).toBe(waiting.src)
      await shot(page, `課堂法寶-抽到-DPR${deviceScaleFactor}`)
      await record(testInfo, `avatars-dpr${deviceScaleFactor}`, { waiting, winners })
    })
  })
}

async function observeWrites(page) {
  await page.evaluate(() => {
    window.__gadgetsWrites = []
    const { transaction } = IDBDatabase.prototype
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (mode === 'readwrite') window.__gadgetsWrites.push({ type: 'IndexedDB', stores })
      return transaction.call(this, stores, mode, options)
    }
    for (const method of ['setItem', 'removeItem', 'clear']) {
      const original = Storage.prototype[method]
      Storage.prototype[method] = function (...args) {
        window.__gadgetsWrites.push({ type: 'Web Storage', method, args })
        return original.apply(this, args)
      }
    }
  })
}

for (const pending of [0, 1]) {
  test(`唯讀 ${pending} 筆待送：逐步比對完整快照、交易與請求，驗離線未建成班`, async ({ page, context }, testInfo) => {
    await enter(page)
    if (pending) {
      await page.evaluate(() => window.__pptTest.demoClass.pauseOnePending())
      await page.evaluate(() => window.__pptTest.demoClass.createNeedsAttention(1))
    }
    else {
      await replaceStudents(page, roster, { notCreated: true })
      await context.setOffline(true)
    }
    // 看同一時間點的完整摘要。先用一段同樣長度的時間對照沒有開窗的背景同步。
    const now = await page.evaluate(() => Date.now())
    const snapshot = () => page.evaluate(at => window.__pptTest.gadgets.snapshot(at), now)
    const before = await snapshot()
    expect(before.queuedOps).toHaveLength(pending)
    expect(before.needsAttention).toHaveLength(pending)
    expect(before.notCreated).toBe(!pending)
    expect(await page.evaluate(() => navigator.onLine)).toBe(Boolean(pending))
    const requests = []
    page.on('request', request => {
      const method = request.method()
      const pathname = new URL(request.url()).pathname
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !pathname.startsWith('/api/v2/read/')) requests.push({ method, pathname })
    })
    const storage = () => page.evaluate(() => ({
      local: Object.entries(localStorage).sort(),
      session: Object.entries(sessionStorage).sort(),
    }))
    const beforeStorage = await storage()
    await observeWrites(page)
    const steps = {}
    async function check(step) {
      const state = await snapshot()
      const writes = await page.evaluate(() => window.__gadgetsWrites)
      expect(state, step).toEqual(before)
      expect(writes, step).toEqual([])
      const currentStorage = await storage()
      expect(currentStorage, step).toEqual(beforeStorage)
      expect(requests, step).toEqual([])
      steps[step] = { snapshot: state, writes, storage: currentStorage, requests: [...requests] }
    }
    await page.clock.runFor(4000)
    await check('無視窗基準')
    await openWork(page)
    await check('開窗')
    await customTime(page, 0, 1)
    await button(page, '開始').click()
    await check('開始')
    await button(page, '暫停').click()
    await check('暫停')
    await button(page, '開始').click()
    await openDraw(page, 25)
    await check('分頁切換')
    await page.clock.runFor(1000)
    await expect(alert(page)).toBeVisible()
    await check('到期')
    await alert(page).getByRole('button', { name: '好的' }).click()
    await check('確認')
    await button(page, '開始抽籤').click()
    await check('抽取')
    await page.clock.runFor(3000)
    await expect(winnerList(page)).toHaveCount(1)
    await check('結果')
    await button(page, '關閉').click()
    await check('關窗')
    await openWork(page)
    await check('重開')
    await record(testInfo, `readonly-${pending}`, { at: now, baseline: before, steps })
  })
}

test('常駐說明：專注時鐘未開始時省略副標與狀態，計時及控制位置穩定', async ({ page }) => {
  await enter(page)
  await openWork(page)
  const dialog = dialogOf(page)
  await expect.soft(dialog.getByText('上課小工具，讓課堂更順暢', { exact: true })).toHaveCount(0)
  await expect.soft(dialog.getByText('準備開始', { exact: true })).toHaveCount(0)
  await shot(page, '課堂法寶-專注時鐘未開始')
  const positions = () => dialog.getByRole('tabpanel', { name: '專注時鐘' }).evaluate(panel =>
    [...panel.querySelectorAll('.ppt-gadgets__time, button, input')].map(element => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }))
  await dialog.evaluate(async panel => {
    await document.fonts.ready
    await Promise.all(panel.getAnimations().map(animation => animation.finished))
  })
  const idle = await positions()
  await button(page, '開始').click()
  await expect(dialog.getByText('專注中...', { exact: true })).toBeVisible()
  await button(page, '暫停').click()
  await expect(dialog.getByText('暫停中', { exact: true })).toBeVisible()
  expect(await positions()).toEqual(idle)
  await button(page, '重設').click()
  await expect(time(page)).toHaveText('00:00')
  expect(await positions()).toEqual(idle)
})

test('常駐說明：抽籤輪播省略狀態，原有按鈕與得主照常顯示', async ({ page }) => {
  await enter(page)
  await randomOrder(page)
  await openWork(page)
  await openDraw(page, 25)
  await expect.soft(reel(page).getByText('等待抽籤', { exact: true })).toHaveCount(0)
  await shot(page, '課堂法寶-幸運抽籤未開始')
  await button(page, '開始抽籤').click()
  await expect(button(page, '抽籤中...')).toBeDisabled()
  await expect.soft(reel(page).getByText('抽籤中...', { exact: true })).toHaveCount(0)
  await page.clock.runFor(3000)
  await expect(winnerList(page)).toHaveText([roster[0].value.name])
  await expect(button(page, '開始抽籤')).toBeEnabled()
})
import { revealWorkFunctions } from './work-menu-fixture.js'
