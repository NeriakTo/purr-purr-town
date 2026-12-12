import { expect, test } from '@playwright/test'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { button, commentRow, entryOf, inspect, open, semester } from './comments-fixture.js'
import {
  assessmentRow, blockAssessmentStorage, enterAssessment, historicalTerm, holdAssessmentStorage,
  openWithPin, patchAssessmentStorage, saveType, takeAssessmentShot,
} from './comment-assessment-editor-fixture.js'

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei', hasTouch: true })

const groups = [
  ['【敬愛人】', 'respect', [
    '1.友愛同學，幫助他人，替別人著想', '2.接納和尊重不同文化的人', '3.感謝生活中為我們服務的人',
    '4.讚美他人，並學習他人的長處', '5.誠實面對錯誤，勇於改正',
  ]],
  ['【愛整潔】', 'cleanliness', [
    '1.飯前便後洗手、飯後潔牙漱口', '2.書包、抽屜和教室保持整潔，物歸定位', '3.保持儀容整潔，定期修剪指甲',
    '4.垃圾不落地，維護校園整潔', '5.正確使用廁所，保持整潔',
  ]],
  ['【守秩序】', 'order', [
    '1.遵守排隊及行進秩序', '2.不喧嘩、奔跑、做危險動作及拿東西丟人', '3.遵守用餐秩序，不邊走邊吃',
    '4.按時到校，上課不遲到', '5.遵守公物使用規定，不隨意破壞',
  ]],
  ['【有禮貌】', 'courtesy', [
    '1.會向師長、來賓及同學問好', '2.常說「請、謝謝、對不起」', '3.仔細聆聽別人發言',
    '4.言行有禮，輕聲細語、不說粗暴的話', '5.虛心接受師長的指導',
  ]],
  ['【做環保】', 'environment', [
    '1.做好垃圾分類、垃圾減量', '2.懂得資源回收再利用', '3.學校午餐、戶外活動時，自備餐具用餐',
    '4.節約能源，隨手關燈、關水龍頭', '5.愛物惜物，不浪費資源',
  ]],
]
const records = [
  ['團體活動紀錄', 'group_activity'], ['公共服務紀錄－校內服務', 'school_service'],
  ['公共服務紀錄－社區服務', 'community_service'], ['校內外特殊表現－校內特殊表現', 'school_performance'],
  ['校內外特殊表現－校外特殊表現', 'external_performance'],
]
const ratings = ['完全符合', '大部分符合', '部分符合', '待改進']
const ratingKeys = groups.flatMap(([, key, questions]) => questions.map((_, index) => key + '_' + (index + 1)))
const tabNames = ['評語', '行為', '多元表現']
const exact = name => ({ name, exact: true })
const tab = (root, name) => root.getByRole('tab', exact(name))
const panel = root => root.getByRole('tabpanel')
const select = (root, name) => panel(root).getByRole('combobox', exact(name))
const field = (root, name) => panel(root).getByRole('textbox', exact(name))
const preset = root => button(panel(root), '一鍵預設（大部分符合）')
const issue = page => page.getByRole('alertdialog', exact('需要處理'))
const student = (root, seat = '01') => button(root, new RegExp('測試' + seat))
const term = root => root.getByRole('combobox', exact('學期'))
const firstQuestion = groups[0][2][0]
const lastQuestion = groups.at(-1)[2].at(-1)
const suggestion = '【敬愛人】具體建議'
const queue = async page => (await inspect(page)).queue
const size = (page, count) => expect.poll(async () => (await queue(page)).length).toBe(count)
const selectTab = async (root, name) => {
  await tab(root, name).click()
  await expect(tab(root, name)).toHaveAttribute('aria-selected', 'true')
  await expect(panel(root)).toHaveCount(1)
}
const expandStudent = async (root, seat) => {
  await student(root, seat).click()
  await expect(tab(root, '評語')).toHaveAttribute('aria-selected', 'true')
}
const enterBehavior = async (root, seat) => {
  await expandStudent(root, seat)
  await selectTab(root, '行為')
}
const expectAssessmentOnly = async root => {
  for (const label of ['已完成 0/25', '已填紀錄 0', '已鎖定 0']) await expect(root.getByText(label, { exact: true })).toBeVisible()
  await expect(student(root)).toContainText('未填')
}

async function measure(page, root, name) {
  const dimensions = await root.evaluate(dialog => {
    const pane = dialog.querySelector('[role="tabpanel"]:not([hidden])')
    const nodes = [...pane.querySelectorAll('button,select,textarea'), ...dialog.querySelectorAll('[role="tab"]')]
    const boxes = nodes.map(node => node.getBoundingClientRect())
    const labels = [...pane.querySelectorAll('label,legend'), ...nodes]
    return {
      minWidth: Math.min(...boxes.map(box => box.width)), minHeight: Math.min(...boxes.map(box => box.height)),
      font: Math.min(...labels.map(node => parseFloat(getComputedStyle(node).fontSize))),
      overflow: [document.documentElement, dialog, dialog.querySelector('[data-comments-scroll]')].map(node => node.scrollWidth - node.clientWidth),
    }
  })
  expect(dimensions.minWidth).toBeGreaterThanOrEqual(44)
  expect(dimensions.minHeight).toBeGreaterThanOrEqual(44)
  expect(dimensions.font).toBeGreaterThanOrEqual(12)
  expect(dimensions.overflow).toEqual([0, 0, 0])
  console.info(name, JSON.stringify(dimensions))
  await takeAssessmentShot(page, name)
}

for (const width of [1180, 390]) {
  test(`${width} PIN、三面板、原評語上下文及尺寸`, async ({ page }) => {
    await enterAssessment(page, { width, rows: [
      commentRow(1, { observation: '測試原觀察', comment: '測試原評語', motto: '測試原箴言' }),
      assessmentRow(1, { respect_1: '部分符合' }, historicalTerm),
    ] })
    await page.evaluate(() => window.__pptTest.commentGeneration.enable())
    const root = await openWithPin(page)
    await expect(root.getByRole('tablist')).toHaveCount(0)
    await expandStudent(root)
    const list = root.getByRole('tablist', exact('學生資料分頁'))
    await expect(list.getByRole('tab')).toHaveText(tabNames)
    for (const [label, value] of [['觀察紀錄', '測試原觀察'], ['評語', '測試原評語'], ['八字箴言', '測試原箴言']]) {
      await expect(field(root, label)).toHaveValue(value)
    }
    await expect(button(panel(root), '鎖定評語')).toBeVisible()
    await expect(button(panel(root), '鎖定八字箴言')).toBeVisible()
    await expect(button(panel(root), '幫我寫')).toBeVisible()
    await panel(root).getByLabel('科目').selectOption('數學')
    await measure(page, root, width + '-評語')
    for (const name of ['行為', '多元表現']) {
      await selectTab(root, name)
      await expect(field(root, '觀察紀錄')).toHaveCount(0)
      await expect(panel(root)).toHaveAttribute('id', await tab(root, name).getAttribute('aria-controls'))
      await expect(panel(root)).toHaveAccessibleName(name + ' 測試01')
      await expect(panel(root).locator('[placeholder]')).toHaveCount(0)
      if (width === 1180 && name === '行為') {
        expect(await panel(root).getByRole('combobox').evaluateAll(nodes => nodes.every(node => {
          const box = node.getBoundingClientRect()
          const label = node.labels[0].getBoundingClientRect()
          return label.right <= box.left && label.top < box.bottom && label.bottom > box.top
        }))).toBe(true)
      }
      await measure(page, root, width + '-' + name)
    }
    await selectTab(root, '評語')
    await expect(panel(root).getByLabel('科目')).toHaveValue('數學')
    await expect(button(panel(root), '計算細心')).toBeVisible()
    await selectTab(root, '行為')
    await expandStudent(root, '02')
    await expect(root.getByRole('tablist')).toHaveCount(1)
    await selectTab(root, '多元表現')
    await student(root, '02').click()
    await expect(root.getByRole('tablist')).toHaveCount(0)
    await expandStudent(root, '02')
    await selectTab(root, '行為')
    await term(root).selectOption(historicalTerm)
    await expect(root.getByRole('tablist')).toHaveCount(0)
    await expandStudent(root)
    await selectTab(root, '行為')
    await expect(select(root, firstQuestion)).toHaveValue('部分符合')
  })
}

async function typeRating(page, key) {
  // 無頭 Chromium 的系統下拉彈窗由瀏覽器管理，透過原生搜尋鍵操作同一個 select。
  const keyboard = await page.context().newCDPSession(page)
  try {
    await keyboard.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, unmodifiedText: key })
    await keyboard.send('Input.dispatchKeyEvent', { type: 'keyUp', key })
  } finally {
    await keyboard.detach()
  }
}

test('390 手機上下排列、首尾觸控與鍵盤、切頁焦點', async ({ page }) => {
  await enterAssessment(page, { width: 390 })
  const root = await open(page)
  await expandStudent(root)
  await student(root).focus()
  await page.keyboard.press('Tab')
  await expect(tab(root, '評語')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(tab(root, '多元表現')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(tab(root, '評語')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(tab(root, '行為')).toBeFocused()
  await expect(tab(root, '評語')).toHaveAttribute('aria-selected', 'true')
  expect(await tab(root, '行為').evaluate(node => {
    const style = getComputedStyle(node)
    return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2
  })).toBe(true)
  await page.keyboard.press('Space')
  await expect(tab(root, '行為')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Tab')
  await expect(preset(root)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(select(root, firstQuestion)).toBeFocused()
  await typeRating(page, '完')
  await expect(select(root, firstQuestion)).toHaveValue('完全符合')
  const widths = await root.getByRole('tablist').getByRole('tab').evaluateAll(tabs => tabs.map(node => node.getBoundingClientRect().width))
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1)
  const controls = panel(root).getByRole('combobox')
  await expect(controls).toHaveCount(25)
  expect(await controls.evaluateAll(nodes => nodes.every(node => {
    const box = node.getBoundingClientRect()
    const line = node.labels[0].getBoundingClientRect()
    let ancestor = node.parentElement
    while (ancestor && getComputedStyle(ancestor).overflowY !== 'auto') ancestor = ancestor.parentElement
    return box.top >= line.bottom && Math.abs(box.left - line.left) < 1 && Math.abs(box.width - line.width) < 1
      && ancestor === node.closest('[data-comments-scroll]')
  }))).toBe(true)
  for (const [question, value] of [[firstQuestion, '待改進'], [lastQuestion, '大部分符合']]) {
    const control = select(root, question)
    await control.tap()
    await control.selectOption(value)
    await expect(control).toHaveValue(value)
  }
  await field(root, '【做環保】具體建議').focus()
  await page.keyboard.press('Shift+Tab')
  await expect(select(root, lastQuestion)).toBeFocused()
  await typeRating(page, '部')
  await expect(select(root, lastQuestion)).toHaveValue('部分符合')
  await page.keyboard.press('Tab')
  await expect(field(root, '【做環保】具體建議')).toBeFocused()
  await measure(page, root, '390-行為尾端')
  await tab(root, '行為').focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(tab(root, '多元表現')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Tab')
  await expect(field(root, records[0][0])).toBeFocused()
})

test('35 欄逐字、欄序與清空，離線重開、重載及成功收據', async ({ page }) => {
  test.setTimeout(90_000)
  const api = await enterAssessment(page)
  let root = await open(page)
  await enterBehavior(root)
  await expect(panel(root).getByRole('group')).toHaveCount(5)
  const changes = []
  for (const [index, [label, key, questions]] of groups.entries()) {
    const group = panel(root).getByRole('group', exact(label))
    const controls = group.getByRole('combobox')
    await expect(controls).toHaveCount(5)
    expect(await group.locator('select,textarea').evaluateAll(nodes => nodes.map(node => node.tagName)))
      .toEqual(['SELECT', 'SELECT', 'SELECT', 'SELECT', 'SELECT', 'TEXTAREA'])
    for (const [questionIndex, question] of questions.entries()) {
      const control = controls.nth(questionIndex)
      await expect(control).toHaveAccessibleName(question)
      await expect(control).toHaveValue('')
      await expect(control.locator('option')).toHaveText(['請選擇', ...ratings])
      const value = ratings[(index + questionIndex) % 4]
      const keyOfRating = key + '_' + (questionIndex + 1)
      for (const rating of [value, '']) {
        await control.selectOption(rating)
        changes.push({ [keyOfRating]: rating })
        await size(page, changes.length)
      }
    }
    const text = field(root, label + '具體建議')
    await expect(text).toHaveValue('')
    const value = '測試建議' + index + '\n測試第二行'
    await text.fill(value)
    await text.press('Shift+Tab')
    changes.push({ [key + '_suggestion']: value })
    await size(page, changes.length)
  }
  await selectTab(root, '多元表現')
  const texts = panel(root).getByRole('textbox')
  await expect(texts).toHaveCount(5)
  for (const [index, [name, key]] of records.entries()) {
    const text = texts.nth(index)
    await expect(text).toHaveAccessibleName(name)
    await expect(text).toHaveValue('')
    const value = '測試多元' + index + '\n測試第二行'
    await text.fill(value)
    changes.push({ [key]: value })
  }
  await page.keyboard.press('Escape')
  await expect(root).toHaveCount(0)
  const offline = await queue(page)
  expect(offline).toHaveLength(changes.length)
  offline.forEach((op, index) => {
    expect(op.type).toBe(saveType)
    expect(op.payload).toEqual({ ...assessmentRow(1, {}).key, ...changes[index] })
    expect(op.expect).toEqual(index ? { after_op: offline[index - 1].op_id } : { rev: 0 })
  })
  root = await open(page)
  await expandStudent(root)
  await selectTab(root, '多元表現')
  await expect(field(root, records[0][0])).toHaveValue('測試多元0\n測試第二行')
  await page.reload()
  await button(page, '進入村莊').click()
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  root = await open(page)
  await enterBehavior(root)
  for (const [index, [label]] of groups.entries()) {
    await expect(field(root, label + '具體建議')).toHaveValue('測試建議' + index + '\n測試第二行')
  }
  await expectAssessmentOnly(root)
  await api.connect()
  await page.clock.runFor(6000)
  await expect.poll(async () => (await queue(page)).length, { timeout: 15_000 }).toBe(0)
  const { rows } = await inspect(page)
  expect(rows.find(row => row.entity === 'comment_assessment')?.value).toEqual(Object.assign({}, ...changes))
  for (const [label] of groups) await field(root, label + '具體建議').fill('')
  await selectTab(root, '多元表現')
  for (const [index, [name]] of records.entries()) {
    await expect(field(root, name)).toHaveValue('測試多元' + index + '\n測試第二行')
    await field(root, name).fill('')
  }
  await page.keyboard.press('Escape')
  await expect(root).toHaveCount(0)
  await expect.poll(async () => {
    const state = await inspect(page)
    const value = state.rows.find(row => row.entity === 'comment_assessment')?.value
    return state.queue.length === 0 && value && Object.values(value).every(item => item === '')
  }).toBe(true)
})

test('雙鎖下預設一次入列、空操作、失敗重試及學生學期隔離', async ({ page }) => {
  const textKeys = [...groups.map(([, key]) => key + '_suggestion'), ...records.map(([, key]) => key)]
  const textValues = Object.fromEntries(textKeys.map((key, index) => [key, '測試文字' + index]))
  const comment = commentRow(1, { comment: '測試鎖定評語', motto: '測試鎖定箴言', comment_locked: true, motto_locked: true })
  await enterAssessment(page, { rows: [comment, assessmentRow(1, { ...textValues, respect_1: '待改進' }, semester, 4),
    assessmentRow(2, { respect_1: '完全符合', respect_suggestion: '測試02建議', group_activity: '測試02多元' }),
    assessmentRow(1, { respect_1: '部分符合', respect_suggestion: '測試舊建議', group_activity: '測試舊多元' }, historicalTerm)] })
  let root = await open(page)
  await enterBehavior(root)
  await blockAssessmentStorage(page, true)
  await preset(root).click()
  await expect(panel(root).getByRole('alert')).toHaveText('沒有存進這台裝置')
  await expect(select(root, firstQuestion)).toHaveValue('待改進')
  await expect(select(root, lastQuestion)).toHaveValue('')
  await size(page, 0)
  await takeAssessmentShot(page, '本機入列失敗')
  await blockAssessmentStorage(page, false)
  await preset(root).click()
  await size(page, 1)
  const [op] = await queue(page)
  expect(op).toMatchObject({ type: saveType, expect: { rev: 4 } })
  expect(op.payload).toEqual({ ...assessmentRow(1, {}).key,
    ...Object.fromEntries(ratingKeys.map(key => [key, '大部分符合'])) })
  await expect.poll(() => panel(root).getByRole('combobox').evaluateAll(nodes => nodes.map(node => node.value))).toEqual(Array(25).fill('大部分符合'))
  await preset(root).click()
  await selectTab(root, '多元表現')
  await expect(field(root, records[0][0])).toHaveValue(textValues.group_activity)
  await field(root, records[0][0]).fill('測試雙鎖可編輯')
  await selectTab(root, '評語')
  await size(page, 2)
  expect((await queue(page))[1]).toMatchObject({ type: saveType, expect: { after_op: op.op_id },
    payload: { ...assessmentRow(1, {}).key, group_activity: '測試雙鎖可編輯' } })
  for (const [label, value] of [['評語', comment.value.comment], ['八字箴言', comment.value.motto]]) {
    await expect(field(root, label)).toBeDisabled()
    await expect(field(root, label)).toHaveValue(value)
    await expect(button(panel(root), '解除鎖定' + label)).toBeVisible()
  }
  for (const [seat, rating, advice, record] of [['02', '完全符合', '測試02建議', '測試02多元'],
    ['01', '部分符合', '測試舊建議', '測試舊多元']]) {
    if (seat === '01') await term(root).selectOption(historicalTerm)
    await enterBehavior(root, seat)
    await expect(select(root, firstQuestion)).toHaveValue(rating)
    await expect(field(root, suggestion)).toHaveValue(advice)
    await selectTab(root, '多元表現')
    await expect(field(root, records[0][0])).toHaveValue(record)
  }
  await page.keyboard.press('Escape')
  root = await open(page)
  await enterBehavior(root)
  await expect(select(root, firstQuestion)).toHaveValue('大部分符合')
  for (const [label, key] of groups) await expect(field(root, label + '具體建議')).toHaveValue(textValues[key + '_suggestion'])
  await selectTab(root, '多元表現')
  for (const [name, key] of records.slice(1)) await expect(field(root, name)).toHaveValue(textValues[key])
  await size(page, 2)
})

const exits = [
  ['頁籤', async root => tab(root, '多元表現').click(), async root => expect(tab(root, '多元表現')).toHaveAttribute('aria-selected', 'true')],
  ['收合', async root => student(root).click(), async root => expect(root.getByRole('tablist')).toHaveCount(0)],
  ['學生', async root => student(root, '02').click(), async root => expect(tab(root, '評語')).toHaveAttribute('aria-selected', 'true')],
  ['學期', async root => term(root).selectOption(historicalTerm), async root => expect(term(root)).toHaveValue(historicalTerm)],
  ['關窗', async (_root, page) => page.keyboard.press('Escape'), async root => expect(root).toHaveCount(0)],
]
for (const [name, leave, departed] of exits) {
  test(`${name}等本機入列，失敗留草稿，重試只寫舊對象一次`, async ({ page }) => {
    await enterAssessment(page, { rows: [assessmentRow(1, {}, historicalTerm)] })
    const root = await open(page)
    await enterBehavior(root)
    const draft = field(root, suggestion)
    const value = '測試離開\n測試留稿'
    await draft.fill(value)
    await blockAssessmentStorage(page, true)
    const release = await holdAssessmentStorage(page)
    try {
      await leave(root, page)
      await expect(tab(root, '行為')).toHaveAttribute('aria-selected', 'true')
      await expect(draft).toHaveValue(value)
      await expect(term(root)).toHaveValue(semester)
    } finally {
      await release()
    }
    await expect(panel(root).getByRole('alert')).toHaveText('沒有存進這台裝置')
    await expect(draft).toHaveValue(value)
    await expect(draft).toBeFocused()
    await size(page, 0)
    expect(await page.evaluate(() => window.assessmentTestAttempts)).toBe(1)
    await blockAssessmentStorage(page, false)
    await leave(root, page)
    await departed(root)
    await size(page, 1)
    expect(await queue(page)).toMatchObject([{ type: saveType, expect: { rev: 0 },
      payload: { ...assessmentRow(1, {}).key, respect_suggestion: value } }])
    if (name === '關窗') await expect(entryOf(page)).toBeFocused()
  })
}

test('捕捉的基線遇他機更新，交易保留草稿與焦點', async ({ page }) => {
  const api = await enterAssessment(page, { rows: [assessmentRow(1, { respect_suggestion: '測試原值' })] })
  const root = await open(page)
  await enterBehavior(root)
  const draft = field(root, suggestion)
  await draft.fill('測試我的草稿')
  await api.update(assessmentRow(1, { respect_suggestion: '測試新版本', respect_1: '待改進' }, semester, 2))
  await expect(select(root, firstQuestion)).toHaveValue('待改進')
  await tab(root, '多元表現').click()
  await Promise.all([expect(button(panel(root), '要處理 1')).toBeFocused(), expect(draft).toHaveValue('測試我的草稿')])
  await size(page, 0)
  await button(panel(root), '要處理 1').click()
  await expect(issue(page).locator('dt, dd')).toHaveText([suggestion, '目前的內容', '測試新版本', '你的修改', '測試我的草稿'])
  await button(issue(page), '不改了').click()
  for (const name of ['多元表現', '行為']) await selectTab(root, name)
  await expect(draft).toHaveValue('測試新版本')
  const [row] = (await inspect(page)).rows.filter(item => item.entity === 'comment_assessment')
  await patchAssessmentStorage(page, 'confirmedRows', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId, row.entity, row.entityKey],
    { rev: 3 }, { notify: false })
  await preset(root).click()
  await expect(panel(root).getByRole('alert')).toHaveText('沒有存進這台裝置')
  await size(page, 0)
})

test('未建班、未知缺列、破損、不完整、無版號及取消中停用', async ({ page }) => {
  await enterAssessment(page, { rows: [
    commentRow(1, {}), assessmentRow(2, { respect_1: '不合法值' }),
    assessmentRow(3, { respect_1: '部分符合' }), assessmentRow(5, { respect_1: '待改進' }),
  ] })
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ readSyncedSeq: 0, seenSeq: 2 }))
  const root = await open(page)
  await enterBehavior(root)
  const unavailable = async expected => {
    await expect(select(root, firstQuestion)).toBeDisabled()
    await expect(select(root, firstQuestion)).toHaveValue(expected)
    await expect(preset(root)).toBeDisabled()
    await expect(field(root, suggestion)).toBeDisabled()
    await expect(panel(root).getByText('評量資料目前無法編輯')).toBeVisible()
    await selectTab(root, '多元表現')
    await expect(field(root, records[0][0])).toBeDisabled()
  }
  await unavailable('')
  await selectTab(root, '評語')
  await expect(field(root, '觀察紀錄')).toBeEnabled()
  await enterBehavior(root, '02')
  await unavailable('')
  for (const [seat, patch, value] of [['03', { incomplete: true }, ''], ['05', { rev: 0 }, '待改進']]) {
    const { rows } = await inspect(page)
    const row = rows.find(item => item.entity === 'comment_assessment' && item.key.student_id.endsWith('1' + seat))
    await patchAssessmentStorage(page, 'confirmedRows', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId, row.entity, row.entityKey], patch)
    await enterBehavior(root, seat)
    await unavailable(value)
  }
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ readSyncedSeq: 2, notCreated: true }))
  await enterBehavior(root, '04')
  await expect(root.getByText('這個班沒有建成，不能再記')).toBeVisible()
  await expect(preset(root)).toBeDisabled()
  await expect(select(root, firstQuestion)).toBeDisabled()
  await expect(panel(root).getByText('評量資料目前無法編輯')).toHaveCount(0)
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: false }))
  await expect(preset(root)).toBeEnabled()
  await select(root, firstQuestion).selectOption('完全符合')
  await size(page, 1)
  const [op] = await queue(page)
  expect(op.expect).toEqual({ rev: 0 })
  await patchAssessmentStorage(page, 'queuedOps', op.op_id, { status: 'cancelling' })
  await unavailable('完全符合')
})

test('評量拒收回退、跨面板比較、版本重送與單筆放棄', async ({ page }) => {
  const initial = assessmentRow(1, { respect_1: '完全符合', group_activity: '測試確認紀錄' }, semester, 3)
  const api = await enterAssessment(page, { rows: [initial] })
  await api.connect()
  const root = await open(page)
  await enterBehavior(root)
  const finish = api.holdReceipt()
  await select(root, firstQuestion).selectOption('待改進')
  await expect.poll(() => api.requests.length).toBe(1)
  await expectAssessmentOnly(root)
  await api.update(assessmentRow(1, { respect_1: '部分符合', group_activity: '測試他機紀錄' }, semester, 4))
  finish('STALE_STATE')
  await expect(select(root, firstQuestion)).toHaveValue('部分符合')
  const opener = button(panel(root), '要處理 1')
  await opener.click()
  await expect(issue(page)).toContainText('這一欄已有更新，你的修改沒有存')
  await expect(issue(page)).toContainText(firstQuestion)
  await expect(issue(page)).toContainText('部分符合')
  await expect(issue(page)).toContainText('待改進')
  await takeAssessmentShot(page, '評量拒收')
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
  await expect(root.getByText('這個班沒有建成，不能再記')).toBeVisible()
  await opener.click()
  await expect(button(issue(page), '仍要改')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: false }))
  await expect(root.getByText('這個班沒有建成，不能再記')).toHaveCount(0)
  await opener.click()
  await api.update(assessmentRow(1, { respect_1: '完全符合', group_activity: '測試再更新' }, semester, 5))
  await button(issue(page), '仍要改').click()
  await expect(issue(page).getByRole('alert')).toHaveText('這筆修改沒有存')
  expect(api.requests).toHaveLength(1)
  await page.keyboard.press('Escape')
  await opener.click()
  await button(issue(page), '仍要改').click()
  await expect.poll(() => api.requests.length).toBe(2)
  expect(api.requests[1]).toMatchObject({ type: saveType, expect: { rev: 5 }, payload: api.requests[0].payload })
  expect(api.requests[1].op_id).not.toBe(api.requests[0].op_id)
  await expect(issue(page)).toHaveCount(0)
  await expect(select(root, firstQuestion)).toHaveValue('待改進')
  await expect.poll(async () => (await inspect(page)).attention.length).toBe(0)

  api.reject('STALE_STATE')
  await select(root, firstQuestion).selectOption('部分符合')
  await expect(opener).toBeVisible()
  const [cross] = (await inspect(page)).attention
  await patchAssessmentStorage(page, 'needsAttention', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId, cross.operation.op_id], {
    operation: { ...cross.operation, payload: { ...cross.operation.payload, group_activity: '測試跨欄修改' } },
  })
  await selectTab(root, '多元表現')
  await expect(field(root, records[0][0])).toHaveValue('測試再更新')
  api.reject('INVALID_INPUT')
  await field(root, records[1][0]).fill('測試另一筆')
  await field(root, records[1][0]).press('Tab')
  await expect.poll(async () => (await inspect(page)).attention.length).toBe(2)
  await expectAssessmentOnly(root)
  await selectTab(root, '評語')
  await expect(root.getByRole('button', { name: /^要處理/ })).toHaveCount(0)
  await selectTab(root, '行為')
  const [row] = (await inspect(page)).rows.filter(item => item.entity === 'comment_assessment')
  await patchAssessmentStorage(page, 'confirmedRows', [DEMO_SCOPE.accountId, DEMO_SCOPE.classId, row.entity, row.entityKey], { incomplete: true })
  await opener.click()
  await expect(issue(page)).toContainText(firstQuestion)
  await expect(issue(page)).toContainText(records[0][0])
  await expect(issue(page)).toContainText('測試跨欄修改')
  await expect(button(issue(page), '仍要改')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await selectTab(root, '多元表現')
  const other = api.requests.at(-1)
  expect(other.payload.school_service).toBe('測試另一筆')
  expect(cross.operation.client_seq).toBeLessThan(other.client_seq)
  const issues = panel(root).getByRole('button', { name: /^要處理/ })
  await expect(issues).toHaveText(['要處理 2'])
  await issues.click()
  await expect(issue(page)).toContainText(firstQuestion)
  await expect(issue(page)).toContainText(records[0][0])
  await expect(issue(page)).toContainText('測試跨欄修改')
  await button(issue(page), '不改了').click()
  await expect(issue(page)).toHaveCount(0)
  await expect.poll(async () => (await inspect(page)).attention.length).toBe(1)
  await selectTab(root, '行為')
  await expect(opener).toHaveCount(0)
  await selectTab(root, '多元表現')
  await expect(issues).toHaveText(['要處理 1'])
  await issues.click()
  await expect(issue(page)).toContainText(records[1][0])
  await expect(issue(page)).toContainText('測試另一筆')
  await expect(issue(page).getByRole('status')).toHaveText('這筆修改沒有存')
  await button(issue(page), '不改了').click()
  await expect(issue(page)).toHaveCount(0)
  await expect.poll(async () => (await inspect(page)).attention.length).toBe(0)
  await expect(issues).toHaveCount(0)
  await selectTab(root, '行為')
  await expect(opener).toHaveCount(0)
})
