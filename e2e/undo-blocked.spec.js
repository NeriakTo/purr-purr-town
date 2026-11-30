import { expect, test } from '@playwright/test'

// 撤不了小框（經測試入口開八張，假資料照線框 1-8）：由上到下的字、兩個開關、每顆按鈕的三種按法、外觀與間距、
// 五種視窗大小下的尺寸與字、放不下時在小框裡捲。小框開在測試班的工作畫面上。
const READY = '.ppt-app[data-app-status="ready"]'
const COMPACT = '[role="alertdialog"]'
const SYNC = '.ppt-work-topbar [data-sync-kind]'
const MAP_BUTTON = '.ppt-work-topbar__map'
const PRESSES = ['滑鼠', 'Enter', '空白鍵']

// 線框 1-8 第 35 到 50 行，八張依序：[代號, 小字, 現在, 誰改的, 說明句, [[路的字, 按鈕字, 路的代號, 只關小框], …]]。
const CARDS = [
  ['status-changed', '測試09｜數學習作 p.12｜原本記缺交', '補交', '另一台裝置，11/15 10:42', null,
    [['一、把狀態改成你想要的', '去改狀態', 'change-status', false], ['二、只退那筆扣分', '去退扣分', 'refund-deduction', false]]],
  ['correction-changed', '測試07｜國語習作 p.8 的訂正｜想復原「已交回」', '這一輪是已交回，期限被改成 11/20', '你自己，11/15 10:30 改期限', null,
    [['想回到要訂正：退回重訂', '退回重訂', 'return-for-redo', false], ['或取消這一輪，再記一輪', '取消再記一輪', 'cancel-and-record-again', false]]],
  ['legacy-resolved', '測試15｜國語習作 10/30｜原本記缺交', '遲交（舊紀錄，扣分已裁決）', '你自己，11/14 16:20', '這筆舊紀錄的扣分已經裁決，請直接改狀態',
    [['直接改狀態', '去改狀態', 'change-status', false]]],
  ['open-round', '測試12｜數學習作 p.10｜想復原「取消訂正」', '另有一輪要訂正（11/15 建立）', '你自己，11/15 09:50', null,
    [['一、先處理那一輪（取消它，或復原建立它的動作），再復原一次', '看輪次', 'view-rounds', false], ['二、不復原，直接用那一輪', '不復原', 'keep-round', true]]],
  ['effect-active', '測試21｜數學習作 p.12｜原本記缺交', '缺交，扣分已經有一筆有效', '另一台裝置，11/15 10:12', null,
    [['一、把狀態改成你想要的', '去改狀態', 'change-status', false], ['二、只退那筆扣分', '去退扣分', 'refund-deduction', false]]],
  ['tx-corrected', '測試04｜加分：整潔｜想復原', '那筆交易後來更正成 5 點', '你自己，11/15 11:02', null,
    [['在存摺再更正一次', '再更正一次', 'correct-again', false], ['不處理', '不處理', 'leave-as-is', true]]],
  ['tx-reversed', '測試04｜加分：整潔｜想復原', '那筆交易已經退回（系統寫了一筆 0 點的退回）', '你自己，11/15 11:05', '已經退回的交易不能再更正',
    [['另記一筆加扣分調整', '另記調整', 'record-adjustment', false], ['不處理', '不處理', 'leave-as-is', true]]],
  ['item-changed', '測試18｜購買：鉛筆一支｜想退貨', '道具已經用掉', '你自己，11/15 10:55', null,
    [['先復原使用，再退貨', '去復原使用', 'undo-use', false], ['或手動加回點數', '手動加回', 'manual-add-back', false]]],
]

async function openWorkPage(page, { width = 1180, height = 820 } = {}) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.nested))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
  await page.mouse.move(0, 0)
  return pageErrors
}

const settle = page => page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'))

async function openCard(page, card, overrides = {}) {
  await page.evaluate(([key, value]) => window.__pptTest.nested.openUndoBlocked(key, value), [card, overrides])
  await expect(page.locator(COMPACT)).toHaveCount(1)
  await settle(page)
  return page.locator(COMPACT)
}

// 小框裡直接帶字的元素，照文件順序：「標籤:字」，另附每一塊的垂直中心（驗由上到下；同一列的標籤與資料、路的字與按鈕中心相同）。
const readBlocks = compact => compact.evaluate(section => [...section.querySelectorAll('h2, p, dt, dd, h3, li > span, button')]
  .map(element => {
    const rect = element.getBoundingClientRect()
    return { block: `${element.tagName.toLowerCase()}:${element.textContent}`, middle: rect.top + rect.height / 2 }
  }))

function expectedBlocks([, subject, now, who, note, paths], { withWho = true, pathCount = paths.length } = {}) {
  return [
    'h2:這一筆撤不了', `p:${subject}`, 'dt:現在', `dd:${now}`, ...(withWho ? ['dt:誰改的', `dd:${who}`] : []), 'h3:可以走的路',
    ...(note ? [`p:${note}`] : []), ...paths.slice(0, pathCount).flatMap(([text, button]) => [`span:${text}`, `button:${button}`]), 'button:關掉',
  ]
}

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

test('八張的字（1180）：由上到下依序是標題、小字、現在、誰改的、可以走的路、說明句（第 3、6 之二張）、各條路、關掉，和線框逐字相同', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  for (const card of CARDS) {
    const compact = await openCard(page, card[0])
    const blocks = await readBlocks(compact)
    expect(blocks.map(item => item.block), card[0]).toEqual(expectedBlocks(card))
    const middles = blocks.map(item => item.middle)
    expect(middles.every((middle, index) => index === 0 || middle >= middles[index - 1] - 1), `${card[0]} 由上到下`).toBe(true)
    await expect(compact).toHaveAccessibleName('這一筆撤不了')
    await page.keyboard.press('Escape')
    await expect(compact).toHaveCount(0)
  }
  expect(pageErrors).toEqual([])
})

test('兩個開關（1180）：「誰改的」沒有資料時整列不畫、「現在」照常；沒有可退的交易時第 1、5 張只剩第一條路，其他六張不受影響', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  for (const card of CARDS) {
    let compact = await openCard(page, card[0], { who: null })
    expect((await readBlocks(compact)).map(item => item.block), `${card[0]} 沒有誰改的`).toEqual(expectedBlocks(card, { withWho: false }))
    await expect(compact.locator('dt')).toHaveText(['現在'])
    await page.keyboard.press('Escape')

    compact = await openCard(page, card[0], { canRefund: false })
    const refundable = card[0] === 'status-changed' || card[0] === 'effect-active'
    expect((await readBlocks(compact)).map(item => item.block), `${card[0]} 沒有可退的交易`)
      .toEqual(expectedBlocks(card, { pathCount: refundable ? 1 : card[5].length }))
    await page.keyboard.press('Escape')
    await expect(compact).toHaveCount(0)
  }
  expect(pageErrors).toEqual([])
})

async function press(page, locator, how) {
  if (how === '滑鼠') return locator.click()
  await locator.focus()
  return page.keyboard.press(how === 'Enter' ? 'Enter' : 'Space')
}

test('按鈕（1180）：八張的每一顆用滑鼠、Enter、空白鍵各按一次。關掉、不復原、不處理只關小框；其餘記下路的代號；焦點都回到開它的元件；沒有產生待送', async ({ page }) => {
  test.setTimeout(120_000)
  const pageErrors = await openWorkPage(page)
  const sync = page.locator(SYNC)
  const opener = page.locator(MAP_BUTTON)
  const syncBefore = await sync.evaluateAll(markers => markers.map(marker => [marker.dataset.syncKind, marker.textContent]))
  await page.evaluate(() => window.__pptTest.nested.clearPressed())

  for (const card of CARDS) {
    const expected = []
    const buttons = [...card[5].map(([, button, pathKey, closesOnly]) => ({ button, pathKey, closesOnly })), { button: '關掉', closesOnly: true }]
    for (const { button, pathKey, closesOnly } of buttons) {
      for (const how of PRESSES) {
        const compact = await openCard(page, card[0], { returnFocus: MAP_BUTTON })
        await press(page, compact.getByRole('button', { name: button, exact: true }), how)
        await expect(compact, `${card[0]}「${button}」${how}`).toHaveCount(0)
        await expect(opener, `${card[0]}「${button}」${how} 之後焦點`).toBeFocused()
        if (!closesOnly) expected.push(pathKey)
        expect(await page.evaluate(() => window.__pptTest.nested.pressedPaths()), `${card[0]}「${button}」${how}`).toEqual(expected)
      }
    }
    await page.evaluate(() => window.__pptTest.nested.clearPressed())
  }
  expect(await sync.evaluateAll(markers => markers.map(marker => [marker.dataset.syncKind, marker.textContent]))).toEqual(syncBefore)
  expect(pageErrors).toEqual([])
})

test('外觀（1180）：框、底色、圓角、陰影等於一般視窗；寬 384、內距 18；各段字級、粗細、顏色與路的外框；畫出來的間距', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const frame = element => {
    const style = getComputedStyle(element)
    return {
      border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
      background: style.backgroundColor, radius: style.borderTopLeftRadius, shadow: style.boxShadow,
    }
  }
  await page.evaluate(() => window.__pptTest.shell.openTestDialog())
  await settle(page)
  const windowFrame = await page.locator('[role="dialog"]').evaluate(frame)
  await page.keyboard.press('Escape')
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)

  const vars = await resolveVars(page, [
    ['color', 'var(--ppt-text-2)'], ['color', 'var(--ppt-text)'], ['border-top-color', 'var(--ppt-line)'], ['border-top-left-radius', 'var(--ppt-r-2)'],
  ])
  const compact = await openCard(page, 'tx-reversed')
  expect(await compact.evaluate(frame)).toEqual(windowFrame)

  const look = await compact.evaluate(section => {
    const q = selector => section.querySelector(selector)
    const style = element => getComputedStyle(element)
    const rect = element => element.getBoundingClientRect()
    const font = element => `${style(element).fontSize} ${style(element).fontWeight} ${style(element).color}`
    const path = q('li')
    const facts = q('dl')
    const [nowLabel, nowValue, whoLabel] = facts.children
    return {
      width: rect(section).width,
      padding: style(section).padding,
      title: font(q('h2')),
      subject: font(q('p')),
      factLabel: `${style(nowLabel).fontSize} ${style(nowLabel).fontWeight} ${style(nowLabel).whiteSpace}`,
      factValue: `${style(nowValue).fontSize} ${style(nowValue).fontWeight}`,
      heading: `${style(q('h3')).fontSize} ${style(q('h3')).fontWeight}`,
      note: `${style(q('h3 + p')).fontSize} ${style(q('h3 + p')).fontWeight}`,
      pathBorder: `${style(path).borderTopWidth} ${style(path).borderTopStyle} ${style(path).borderTopColor}`,
      pathRadius: style(path).borderTopLeftRadius,
      pathPadding: style(path).padding,
      pathText: style(q('li > span')).fontSize,
      gaps: {
        titleToSubject: rect(q('p')).top - rect(q('h2')).bottom,
        subjectToFacts: rect(facts).top - rect(q('p')).bottom,
        factRows: rect(whoLabel).top - rect(nowLabel).bottom,
        factColumns: rect(nowValue).left - rect(nowLabel).right,
        factsToHeading: rect(q('h3')).top - rect(facts).bottom,
        headingToNote: rect(q('h3 + p')).top - rect(q('h3')).bottom,
        noteToPath: rect(path).top - rect(q('h3 + p')).bottom,
        pathToPath: rect(section.querySelectorAll('li')[1]).top - rect(path).bottom,
        pathTextToButton: rect(path.querySelector('button')).left - rect(path.querySelector('span')).right,
        lastPathToClose: rect(section.querySelector('.ppt-nested-actions button')).top - rect(section.querySelectorAll('li')[1]).bottom,
      },
    }
  })
  expect(Math.abs(look.width - 384)).toBeLessThanOrEqual(1)
  expect(look.padding).toBe('18px')
  expect(look.title).toBe(`17px 700 ${vars['color|var(--ppt-text)']}`)
  expect(look.subject).toBe(`13px 400 ${vars['color|var(--ppt-text-2)']}`)
  expect(look.factLabel).toBe('14px 700 nowrap')
  expect(look.factValue).toBe('14px 400')
  expect(look.heading).toBe('14px 700')
  expect(look.note).toBe('14px 400')
  expect(look.pathBorder).toBe(`1px solid ${vars['border-top-color|var(--ppt-line)']}`)
  expect(look.pathRadius).toBe(vars['border-top-left-radius|var(--ppt-r-2)'])
  expect(look.pathPadding).toBe('6px 8px')
  expect(look.pathText).toBe('13px')
  const near = (value, target) => Math.abs(value - target) <= 1
  const { gaps } = look
  expect(gaps.titleToSubject >= -1 && gaps.titleToSubject <= 3, `標題到小字 ${gaps.titleToSubject}`).toBe(true)
  expect(near(gaps.subjectToFacts, 8), `小字到現在 ${gaps.subjectToFacts}`).toBe(true)
  expect(near(gaps.factRows, 4), `兩列之間 ${gaps.factRows}`).toBe(true)
  expect(near(gaps.factColumns, 10), `標籤到資料 ${gaps.factColumns}`).toBe(true)
  expect(near(gaps.factsToHeading, 8), `到可以走的路 ${gaps.factsToHeading}`).toBe(true)
  expect(near(gaps.headingToNote, 6), `到說明句 ${gaps.headingToNote}`).toBe(true)
  expect(near(gaps.noteToPath, 8), `說明句到第一條路 ${gaps.noteToPath}`).toBe(true)
  expect(near(gaps.pathToPath, 8), `路與路 ${gaps.pathToPath}`).toBe(true)
  expect(near(gaps.pathTextToButton, 8), `路的字到按鈕 ${gaps.pathTextToButton}`).toBe(true)
  expect(near(gaps.lastPathToClose, 14), `最後一條路到關掉 ${gaps.lastPathToClose}`).toBe(true)
  await page.keyboard.press('Escape')

  // 沒有說明句的張：「可以走的路」到第一條路 8。
  const plain = await openCard(page, 'status-changed')
  const headingToPath = await plain.evaluate(section => section.querySelector('li').getBoundingClientRect().top - section.querySelector('h3').getBoundingClientRect().bottom)
  expect(Math.abs(headingToPath - 8), `可以走的路到第一條路 ${headingToPath}`).toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')

  // 沒有小字的測試樣本：標題與內文之間 8。
  await page.evaluate(() => window.__pptTest.nested.openSample())
  await settle(page)
  const sampleGap = await page.locator(COMPACT).evaluate(section => section.querySelector('p').getBoundingClientRect().top - section.querySelector('h2').getBoundingClientRect().bottom)
  expect(Math.abs(sampleGap - 8), `測試樣本標題到內文 ${sampleGap}`).toBeLessThanOrEqual(1)
  expect(pageErrors).toEqual([])
})

const VIEWPORTS = [[1440, 900], [1180, 820], [1024, 768], [820, 1180], [390, 844]]

// 小框整個在視窗內、可點元件不小於 44 見方、帶字的元素不小於 12 像素、整頁沒有水平捲動、小框要不要捲。
const sizeCheck = compact => compact.evaluate(section => {
  const rect = section.getBoundingClientRect()
  const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }
  const small = [...section.querySelectorAll('button')]
    .map(button => button.getBoundingClientRect())
    .filter(box => box.width < 44 || box.height < 44)
  const texts = [...section.querySelectorAll('*')].filter(element => [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()))
  return {
    inside: rect.left >= 0 && rect.top >= 0 && rect.right <= viewport.width && rect.bottom <= viewport.height,
    smallClickables: small.length,
    smallTexts: texts.filter(element => parseFloat(getComputedStyle(element).fontSize) < 12).map(element => element.textContent),
    textCount: texts.length,
    horizontalScroll: document.documentElement.scrollWidth > viewport.width,
    scrolls: section.scrollHeight > section.clientHeight + 1,
  }
})

for (const [width, height] of VIEWPORTS) {
  test(`尺寸與字（${width}×${height}）：八張與測試樣本各開一次，小框整個在視窗內、可點元件不小於 44 見方、字不小於 12、沒有水平捲動`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height })
    const opens = [...CARDS.map(card => ['card', card[0]]), ['sample', null]]
    for (const [kind, key] of opens) {
      if (kind === 'card') await openCard(page, key)
      else {
        await page.evaluate(() => window.__pptTest.nested.openSample())
        await settle(page)
      }
      const result = await sizeCheck(page.locator(COMPACT))
      const label = key ?? '測試樣本'
      expect(result.inside, `${label} 在視窗內`).toBe(true)
      expect(result.smallClickables, `${label} 小於 44 的可點元件`).toBe(0)
      expect(result.textCount, label).toBeGreaterThan(0)
      expect(result.smallTexts, `${label} 小於 12 的字`).toEqual([])
      expect(result.horizontalScroll, `${label} 水平捲動`).toBe(false)
      if (key === 'tx-reversed' && ((width === 390 && height === 844) || (width === 1180 && height === 820))) {
        expect(result.scrolls, '最高的一張不必捲').toBe(false)
      }
      await page.keyboard.press('Escape')
      await expect(page.locator(COMPACT)).toHaveCount(0)
    }
    expect(pageErrors).toEqual([])
  })
}

// 最高的一張在 390 寬約 398 高、1180 寬約 377 高，這兩個高度一定放不下。
for (const [width, height] of [[390, 400], [1180, 360]]) {
  test(`放不下時（${width}×${height}）：最高的一張在小框裡捲，小框高是視窗高減 32，捲得到「關掉」並且按得到`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height })
    const compact = await openCard(page, 'tx-reversed', { returnFocus: MAP_BUTTON })
    const result = await sizeCheck(compact)
    expect(result.scrolls).toBe(true)
    expect(result.inside).toBe(true)
    expect(result.horizontalScroll).toBe(false)
    const box = await compact.boundingBox()
    expect(Math.abs(box.height - (height - 32))).toBeLessThanOrEqual(1)
    const close = compact.getByRole('button', { name: '關掉' })
    await close.scrollIntoViewIfNeeded()
    const hit = await close.evaluate(button => {
      const rect = button.getBoundingClientRect()
      return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === button
    })
    expect(hit).toBe(true)
    await close.click()
    await expect(compact).toHaveCount(0)
    await expect(page.locator(MAP_BUTTON)).toBeFocused()
    expect(pageErrors).toEqual([])
  })
}

// 畫面文字的封閉清單：八張共用的字，加上每一張自己的說明句、路的字與按鈕字；資料字（小字、現在、誰改的）由呼叫端給。
const COMMON_TEXT = ['這一筆撤不了', '現在', '誰改的', '可以走的路', '關掉']
// 線框上不是畫面文字的東西：每張上方的標題、圖說與盤點用語、每條路下面的「帶到」。
const NOT_SCREEN_TEXT = [
  '後來被別人改過', '擋住的是', '另有一輪訂正還沒結束', '要補回的扣分', '那筆交易後來又被更正', '那筆交易已經被退回', '道具狀態已經變了',
  '帶到', '盤點', '圖例', '量測', '這一組的其他狀態', '七列各一張', '分流', '巢狀', '復原失敗',
]
// 盤點編號（大寫英文字母接數字）、規劃文件的節次（數字.數字）與文件代號（0 開頭的兩位數接小寫字母）的樣子。
const CODE_PATTERNS = [/[A-Z]+\d/, /\d\.\d/, /\b0\d[a-z]\b/]

test('畫面文字（1180）：八張看得到的字與按鈕名稱都在封閉清單加假資料裡；沒有每張上方的標題、圖說、盤點編號、規劃用語；沒有另外的提示文字', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  for (const card of CARDS) {
    const [key, subject, now, who, note, paths] = card
    const allowed = new Set([...COMMON_TEXT, subject, now, who, ...(note ? [note] : []), ...paths.flatMap(([text, button]) => [text, button])])
    const compact = await openCard(page, key)
    const seen = await compact.evaluate(section => {
      const texts = []
      const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const text = walker.currentNode.textContent.trim()
        if (text) texts.push(text)
      }
      const hints = [...section.querySelectorAll('[title], [aria-label], [aria-description], [placeholder], [alt]')].length
      return { texts, hints, all: section.textContent }
    })
    const names = await compact.getByRole('button').evaluateAll(buttons => buttons.map(button => button.textContent))
    expect(seen.texts.filter(text => !allowed.has(text)), key).toEqual([])
    expect(names.filter(name => !allowed.has(name)), key).toEqual([])
    expect(seen.hints, key).toBe(0)
    expect(NOT_SCREEN_TEXT.filter(word => seen.all.includes(word)), key).toEqual([])
    expect(CODE_PATTERNS.filter(pattern => pattern.test(seen.all)).map(String), key).toEqual([])
    await page.keyboard.press('Escape')
    await expect(compact).toHaveCount(0)
  }
  expect(pageErrors).toEqual([])
})
