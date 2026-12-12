import { expect, test } from '@playwright/test'
import { DEMO_ROWS } from '../src/revamp/testing/demo/demo-class.js'
import { batchId, behaviorChanges, commentMember, enterCommentHistory, longComment, longObservation,
  recordsChanges, standardMembers } from './agent-history-comments-fixture.js'
import { batch, button, diff, expand, openClassroomHistory, student } from './agent-history-classroom-fixture.js'
import { historicalTerm } from './comment-assessment-editor-fixture.js'
import { dialogOf, open, expand as expandStudent, semester } from './comments-fixture.js'
import { pinPrompt, typeTestPin } from './pin-fixture.js'

const panel = (dialog, name) => dialog.getByRole('tab', { name, exact: true })
const labeled = (root, name) => root.getByLabel(name, { exact: true })
const termPicker = root => root.getByRole('combobox', { name: '學期', exact: true })
const target = '[data-history-destination]'
const original = '.ppt-history-original'
const back = '回到小野摘要'

async function setup(page, options = {}) {
  await page.setViewportSize({ width: 1830, height: 974 })
  const fixture = await enterCommentHistory(page, options)
  const root = await openClassroomHistory(page, options.section)
  const card = await expand(root, batchId)
  const go = (index = 0) => card.getByRole('button', { name: /^前往更正：/ }).nth(index)
  async function openAt(index) {
    await go(index).click()
    await expect(button(dialogOf(page), back)).toBeVisible()
    return dialogOf(page)
  }
  return { ...fixture, root, card, go, openAt }
}

async function exactTarget(control) {
  await expect(control).toHaveAttribute('data-history-destination', 'true')
  await expect(control.locator('..')).not.toHaveAttribute('data-history-destination')
}

async function returnToSummary(dialog, flow, index = 0) {
  const scroll = flow.root.locator('.ppt-agent-history')
  const previousTop = await scroll.evaluate(node => node.scrollTop)
  await button(dialog, back).click()
  await expect(dialog).toHaveCount(0)
  await expect(flow.go(index)).toBeFocused()
  await expect(flow.root.getByRole('combobox', { name: '日期' })).toHaveValue('2026-12-07')
  await expect(flow.card.getByRole('button', { name: /^收起/ })).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(previousTop)
}

test('PIN 可取消，通過後展開正確學生並只框住改過的評語輸入框', async ({ page }) => {
  const flow = await setup(page, { pin: true })
  await flow.go().click()
  await expect(pinPrompt(page)).toBeVisible()
  await expect(dialogOf(page)).toHaveCount(0)
  await button(pinPrompt(page), '取消').click()
  await expect(flow.go()).toBeFocused()
  await flow.go().click()
  await typeTestPin(page)
  const dialog = dialogOf(page)
  await expect(termPicker(dialog)).toHaveValue(semester)
  await expect(panel(dialog, '評語')).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.getByRole('tabpanel', { name: '評語 測試01', exact: true })).toBeVisible()
  const observation = labeled(dialog, '觀察紀錄')
  const comment = labeled(dialog, '評語')
  await exactTarget(observation)
  await exactTarget(comment)
  await expect(observation.locator('xpath=following-sibling::*[1]')).toHaveClass(/ppt-history-original/)
  await expect(comment.locator('xpath=following-sibling::*[1]')).toHaveClass(/ppt-history-original/)
  await expect(labeled(dialog, '八字箴言').locator('..').locator(original)).toHaveCount(0)
  await expect(dialog.locator(target)).toHaveCount(2)
  await expect(observation).toBeFocused()
  await comment.fill(longComment)
  await button(dialog, back).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => flow.sent.map(({ type, payload }) => [type, payload])).toEqual([
    ['comment.save', { student_id: student(1).id, semester, comment: longComment }],
  ])
  await expect(flow.go()).toBeFocused()
  await expect(flow.card.getByText('可更正', { exact: true })).toHaveCount(3)
})

test('鎖定落在按鈕，修改前的旗標在輸入框下方並可鎖回', async ({ page }) => {
  const flow = await setup(page)
  await flow.go(1).click()
  const first = dialogOf(page)
  const lock = button(first, '鎖定評語')
  await exactTarget(lock)
  await expect(lock).toBeFocused()
  await expect(labeled(first, '評語').locator('xpath=following-sibling::*[1]')).toHaveText('小野修改前：已鎖定')
  await lock.click()
  await expect.poll(() => flow.sent.map(({ type, payload }) => [type, payload])).toEqual([
    ['comment.set_lock', { student_id: student(1).id, semester, comment_locked: true, motto_locked: false }],
  ])
  await returnToSummary(first, flow, 1)
})

test('兩欄鎖定都加框，焦點先到八字箴言', async ({ page }) => {
  const flow = await setup(page, { members: [commentMember('comment.set_lock',
    [diff('comment_locked', true, false), diff('motto_locked', false, true)])] })
  const dialog = await flow.openAt()
  await expect(button(dialog, '鎖定八字箴言')).toBeFocused()
  await expect(dialog.locator('button' + target)).toHaveCount(2)
  await expect(dialog.locator(original)).toHaveText(['小野修改前：未鎖定', '小野修改前：已鎖定'])
})

for (const { title, changes, tab } of [
  { title: '評分與建議', changes: behaviorChanges, tab: '行為' },
  { title: '只改多元表現', changes: recordsChanges, tab: '多元表現' },
  { title: '跨兩個分頁', changes: [...recordsChanges, ...behaviorChanges], tab: '行為' },
]) {
  test('評量落點依欄位選頁並保留原值：' + title, async ({ page }) => {
    const flow = await setup(page, { members: [commentMember('comment_assessment.save', changes)] })
    const dialog = await flow.openAt()
    await expect(panel(dialog, tab)).toHaveAttribute('aria-selected', 'true')
    if (tab === '行為') {
      const rate = dialog.locator('select' + target)
      await exactTarget(rate)
      await expect(rate).toBeFocused()
      await expect(dialog.locator('textarea' + target)).toHaveCount(1)
      await expect(dialog.locator(original)).toHaveText(['小野修改前：部分符合', '小野修改前：（空白）'])
      await rate.selectOption('部分符合')
      await expect.poll(() => flow.sent.map(({ type, payload }) => [type, payload])).toEqual([
        ['comment_assessment.save', { student_id: student(1).id, semester, respect_1: '部分符合' }],
      ])
    }
    if (changes.includes(recordsChanges[0])) {
      if (tab !== '多元表現') await panel(dialog, '多元表現').click()
      const record = labeled(dialog, '團體活動紀錄')
      await exactTarget(record)
      await expect(dialog.locator(original)).toHaveText('小野修改前：合成原活動\n合成續行', { useInnerText: true })
      if (tab === '多元表現') await expect(record).toBeFocused()
    }
    await expect(dialog.getByRole('button', { name: /^展開小野/ })).toHaveCount(0)
    await returnToSummary(dialog, flow)
  })
}

test('可切不同學期，查無學期顯示一行錯誤且保留預設', async ({ page }) => {
  const flow = await setup(page, { members: [
    commentMember('comment.save', standardMembers[0].changes, 1, historicalTerm),
    commentMember('comment.save', standardMembers[0].changes, 1, '109-1'),
  ] })
  const known = await flow.openAt()
  await expect(termPicker(known)).toHaveValue(historicalTerm)
  await expect(known.locator(target)).toHaveCount(2)
  await termPicker(known).selectOption(semester)
  await expandStudent(known)
  await expect(known.locator(target)).toHaveCount(0)
  await termPicker(known).selectOption(historicalTerm)
  await expandStudent(known)
  await expect(known.locator(target)).toHaveCount(2)
  await returnToSummary(known, flow)
  const unknown = await flow.openAt(1)
  await expect(termPicker(unknown)).toHaveValue(semester)
  await expect(unknown.getByRole('alert').and(unknown.getByText('暫時找不到這個學期的評語。', { exact: true }))).toBeVisible()
  await expect(unknown.locator(target)).toHaveCount(0)
})

test('查無學生留在摘要且不開 PIN', async ({ page }) => {
  const roster = DEMO_ROWS.map(row => row.entity === 'student' && row.key.student_id === student(1).id
    ? { ...row, rev: row.rev + 1, value: { ...row.value, enrollment_status: 'transferred' } } : row)
  const flow = await setup(page, { pin: true, roster,
    members: [commentMember('comment.save', []), commentMember('comment.save', [], 99)] })
  for (const index of [0, 1]) {
    await flow.go(index).click()
    await expect(flow.root.getByRole('alert')).toHaveText('暫時找不到這位學生。')
    await expect(pinPrompt(page)).toHaveCount(0)
    await expect(dialogOf(page)).toHaveCount(0)
  }
})

test('同值重送仍開到學生與分頁，無外框或原值', async ({ page }) => {
  const flow = await setup(page, { members: [
    commentMember('comment.save', [diff('comment', '合成同值', '合成同值')]),
    commentMember('comment_assessment.save', []),
  ] })
  for (const [index, tab] of ['評語', '行為'].entries()) {
    const dialog = await flow.openAt(index)
    await expect(dialog.getByRole('tabpanel', { name: tab + ' 測試01', exact: true })).toBeVisible()
    await expect(dialog.locator(target + ', ' + original)).toHaveCount(0)
    await returnToSummary(dialog, flow, index)
  }
})

test('長文字可展開及收合，原樣保留換行，短箴言不顯示按鈕', async ({ page }) => {
  const flow = await setup(page, { members: [commentMember('comment.save', [
    diff('observation', '合成第一行\n合成第二行', '合成新觀察'),
    diff('motto', '合成簡短的原值箴言', '合成新箴言'),
    diff('comment', longComment, '合成新評語'),
  ])] })
  const dialog = await flow.openAt()
  const line = labeled(dialog, '評語').locator('..').locator(original)
  const toggle = button(line, '展開小野修改前的評語')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const height = await line.evaluate(node => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight))
  expect(height).toBeLessThanOrEqual(1.5)
  await line.locator('span').first().click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  const collapse = button(line, '收合小野修改前的評語')
  await expect(collapse).toHaveAttribute('aria-expanded', 'true')
  await expect(line.locator('[data-comment-history-full]')).toHaveJSProperty('textContent', longComment)
  expect(await line.locator('[data-comment-history-full]').evaluate(node => getComputedStyle(node).userSelect)).not.toBe('none')
  await collapse.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(button(dialog, '展開小野修改前的觀察紀錄')).toBeVisible()
  await expect(button(dialog, '展開小野修改前的八字箴言')).toHaveCount(0)
  await returnToSummary(dialog, flow)
  const reopened = await flow.openAt()
  await expect(button(reopened, '展開小野修改前的評語')).toHaveAttribute('aria-expanded', 'false')
})

test('地圖開啟更正後返回摘要，平常開啟維持一般入口', async ({ page }) => {
  const flow = await setup(page, { section: 'map' })
  const dialog = await flow.openAt()
  await expect(labeled(dialog, '觀察紀錄')).toBeFocused()
  await returnToSummary(dialog, flow)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  const normal = await open(page)
  await expandStudent(normal)
  await expect(panel(normal, '評語')).toHaveAttribute('aria-selected', 'true')
  await expect(normal.locator(target + ', ' + original)).toHaveCount(0)
  await expect(button(normal, back)).toHaveCount(0)
})

test('觀察紀錄長度恰為五千字且落點顯示全文', async ({ page }) => {
  expect(longObservation).toHaveLength(5000)
  const flow = await setup(page)
  const dialog = await flow.openAt()
  await button(dialog, '展開小野修改前的觀察紀錄').click()
  await expect(dialog.locator('[data-comment-history-full]')).toHaveJSProperty('textContent', longObservation)
})

test('未建班仍能看原值，停用時焦點在欄位外層', async ({ page }) => {
  const flow = await setup(page)
  await page.evaluate(() => window.__pptTest.studentMode.setClassState({ notCreated: true }))
  const dialog = await flow.openAt()
  const field = labeled(dialog, '觀察紀錄')
  await expect(dialog.getByText('這個班沒有建成，不能再記', { exact: true })).toBeVisible()
  await expect(field).toBeDisabled()
  await exactTarget(field)
  await expect(field.locator('..')).toBeFocused()
  await expect(field.locator('..').locator(original)).toBeVisible()
})

test('本機寫入失敗會留在落點並保留尚未存檔的文字', async ({ page }) => {
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, ...args) {
      if (this.name === 'queuedOps' && value.type === 'comment.save') {
        throw new DOMException('合成寫入失敗', 'QuotaExceededError')
      }
      return add.call(this, value, ...args)
    }
  })
  const flow = await setup(page)
  const dialog = await flow.openAt()
  const field = labeled(dialog, '評語')
  await field.fill('合成未存草稿')
  await button(dialog, back).click()
  await expect(field.locator('..').getByRole('alert')).toHaveText('沒有存進這台裝置')
  await expect(field).toHaveValue('合成未存草稿')
  expect(flow.sent).toEqual([])
})

test('封存班的外框與原值保留，焦點落在停用欄位外層', async ({ page }) => {
  const roster = DEMO_ROWS.map(row => row.entity === 'class'
    ? { ...row, rev: 2, value: { ...row.value, status: 'archived' } } : row)
  const flow = await setup(page, { roster })
  const dialog = await flow.openAt()
  await expect(dialog.getByText('這個班已封存，不能再記', { exact: true })).toBeVisible()
  const field = labeled(dialog, '觀察紀錄')
  await expect(field).toBeDisabled()
  await exactTarget(field)
  await expect(field.locator('..')).toBeFocused()
  await expect(field.locator('..').locator(original)).toBeVisible()
})

test('摘要捲離頂端後，返回仍保留原列的焦點與捲動位置', async ({ page }) => {
  const members = [commentMember('comment.save', standardMembers[0].changes)]
  const batches = Array.from({ length: 15 }, (_, index) => batch('合成評語批次' + index, members))
  await page.setViewportSize({ width: 1180, height: 820 })
  await enterCommentHistory(page, { batches })
  const root = await openClassroomHistory(page)
  const card = await expand(root, batches.at(-1).batch_id)
  const go = button(card, '前往更正：1號 測試01 評語')
  await go.scrollIntoViewIfNeeded()
  const scroll = root.locator('.ppt-agent-history')
  const top = await scroll.evaluate(node => node.scrollTop)
  expect(top).toBeGreaterThan(0)
  await go.click()
  const dialog = dialogOf(page)
  await button(dialog, back).click()
  await expect(go).toBeFocused()
  await expect(root.getByRole('combobox', { name: '日期', exact: true })).toHaveValue('2026-12-07')
  await expect(card.getByRole('button', { name: /^收起/ })).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(top)
})

test('沒有換行的長原文超過欄寬時才出現展開鈕', async ({ page }) => {
  const previous = '合成' + '評'.repeat(298)
  const flow = await setup(page, { members: [commentMember('comment.save', [
    diff('comment', previous, '合成新評語'),
    diff('motto', '合成短箴言', '合成新箴言'),
  ])] })
  const dialog = await flow.openAt()
  await expect(button(dialog, '展開小野修改前的八字箴言')).toHaveCount(0)
  await button(dialog, '展開小野修改前的評語').click()
  await expect(dialog.locator('[data-comment-history-full]')).toHaveJSProperty('textContent', previous)
})
