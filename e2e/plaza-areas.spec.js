import { expect, test } from '@playwright/test'
import { buildPlaza } from '../src/revamp/plaza/plaza-model.js'
import { DEMO_ROWS, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

// 村民廣場的數字與分區：卡上的值、標題列六格、讀的是預估結果、分區與收合、標題列外觀。
// 狀態一律經測試入口（window.__pptTest）帶入；預期值另外用同一支純函式在測試這邊算（列照測試入口寫進去的內容另存一份），
// 六格再加一組手算的固定數字，純函式算錯時這裡也會失敗。
const READY = '.ppt-app[data-app-status="ready"]'
const PROPOSAL = 'submission_proposal'

async function openWorkPage(page, width = 1180, height = 900) {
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

// 測試這邊另存的一份列（預估結果的樣子）：照測試入口寫進去的內容與預估函式的規則同步更新。
class Mirror {
  constructor() {
    this.rows = DEMO_ROWS.map(row => ({ ...row, value: { ...row.value }, pendingOperations: [] }))
  }

  find(entity, key) {
    return this.rows.find(row => row.entity === entity && Object.entries(key).every(([name, value]) => row.key[name] === value))
  }

  upsert(entity, key, value, opId) {
    const row = this.find(entity, key) ?? (this.rows.push({ entity, key, value: {}, pendingOperations: [] }), this.rows.at(-1))
    row.value = { ...row.value, ...value }
    if (opId) row.pendingOperations.push({ op_id: opId, status: 'queued' })
  }

  seeded({ tasks, submissions }) {
    for (const row of [...tasks, ...submissions]) this.upsert(row.entity, row.key, row.value)
  }

  // 改繳交狀態的預估：繳交列換成新狀態；狀態真的變了時把提議清掉（ops/schoolwork.definitions.js 的 projectStatus）。
  setStatus(taskId, seat, status, opId) {
    const key = { task_id: taskId, student_id: studentIdOf(seat) }
    const current = this.find('submission', key)?.value
    this.upsert('submission', key, { status, assignment_active: true }, opId)
    if (current?.assignment_active !== true || current.status !== status) this.upsert(PROPOSAL, key, { proposed_status: null, op_id: opId }, opId)
  }

  propose(taskId, seat, proposed, opId) {
    this.upsert(PROPOSAL, { task_id: taskId, student_id: studentIdOf(seat) }, { proposed_status: proposed, op_id: opId }, opId)
  }

  confirmation(id, { seat = null, taskId = null, kind = 'leader_proposal', status = 'pending' }) {
    this.upsert('confirmation', { confirmation_id: id }, {
      kind, status, task_id: taskId, student_id: seat === null ? null : studentIdOf(seat), proposed_status: kind === 'agent_held' ? null : 'on_time',
    })
  }

  student(seat, changes) {
    this.upsert('student', { student_id: studentIdOf(seat) }, changes)
  }

  plaza(date) {
    return buildPlaza({ rows: this.rows, date })
  }
}

const TILE_KEYS = ['allDone', 'hasLate', 'incomplete', 'allLeave', 'pending', 'toConfirm']
const tileValues = page => page.locator('[data-ppt-count]').evaluateAll(elements => Object.fromEntries(elements.map(element =>
  [element.dataset.pptCount, Number(element.querySelector('.ppt-plaza-tile__number').textContent)])))

async function expectTiles(page, expected) {
  await expect.poll(() => tileValues(page)).toEqual(Object.fromEntries(TILE_KEYS.map(key => [key, expected[key]])))
}

// 三份今天截止的作業：各種狀態、不參與、沒有繳交列、整天請假都有（每位村民的狀態見下面手算的註解）。
const THREE_TASKS = [
  { counts: { on_time: 14, late: 2, makeup: 1, pending: 1, missing: 1, leave: 5, exempt: 1 } },
  { counts: { on_time: 15, late: 1, makeup: 1, missing: 1, leave: 5, none: 2 } },
  { counts: { on_time: 17, missing: 1, leave: 4, inactive: 3 } },
]

test('標題列六格：數字等於純函式的值（含不參與、沒有繳交列、整天請假、預估提議蓋過確認列、小野暫緩不算）；建一筆改繳交狀態的待送後跟著變', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const mirror = new Mirror()
  const seeded = await page.evaluate(tasks => window.__pptTest.workPage.seedTodayTasks(tasks), THREE_TASKS)
  mirror.seeded(seeded)
  const [t1, t2, t3] = seeded.tasks.map(row => row.key.task_id)
  // 手算（座號：三份的狀態）：1–14 準時；15、16 有遲交；17 補交；18 待收缺交缺交；19 缺交請假請假；
  // 20–22 三份請假；23 請假請假不參與；24 請假、沒有列、不參與；25 免交、沒有列、不參與。
  await expectTiles(page, { allDone: 17, hasLate: 2, incomplete: 4, allLeave: 4, pending: 3, toConfirm: 0 })

  const ops = await page.evaluate(async ([task1, task2, task3, six]) => {
    const { plaza, workPage } = window.__pptTest
    const ids = {}
    ids.c2 = await plaza.addConfirmation({ seat: 2, taskId: task1 })
    ids.c3 = await plaza.addConfirmation({ kind: 'agent_held' })
    ids.c4 = await plaza.addConfirmation({ seat: 4, taskId: task2, status: 'confirmed' })
    ids.p5 = await plaza.proposeSubmission({ seat: 5, taskId: task3, proposedStatus: 'late' })
    ids.c6 = await plaza.addConfirmation({ seat: 6, taskId: task1 })
    ids.s6 = await workPage.setSubmissionStatus({ taskId: task1, studentId: six, status: 'late' })
    return ids
  }, [t1, t2, t3, studentIdOf(6)])
  mirror.confirmation(ops.c2, { seat: 2, taskId: t1 })
  mirror.confirmation(ops.c3, { kind: 'agent_held' })
  mirror.confirmation(ops.c4, { seat: 4, taskId: t2, status: 'confirmed' })
  mirror.propose(t3, 5, 'late', ops.p5)
  mirror.confirmation(ops.c6, { seat: 6, taskId: t1 })
  mirror.setStatus(t1, 6, 'late', ops.s6)
  const after = mirror.plaza(seeded.date).counts
  expect(after).toEqual({ allDone: 17, hasLate: 3, incomplete: 4, allLeave: 4, pending: 3, toConfirm: 2 })
  await expectTiles(page, after)

  // 座號 19 的第一份改成準時（待送）：都完成多一人、未完成少一人
  const op19 = await page.evaluate(([task, studentId]) => window.__pptTest.workPage.setSubmissionStatus({ taskId: task, studentId, status: 'on_time' }), [t1, studentIdOf(19)])
  mirror.setStatus(t1, 19, 'on_time', op19)
  const changed = mirror.plaza(seeded.date).counts
  expect(changed).toEqual({ allDone: 18, hasLate: 3, incomplete: 3, allLeave: 4, pending: 3, toConfirm: 2 })
  await expectTiles(page, changed)
  expect(pageErrors).toEqual([])
})

const cardValues = page => page.locator('.ppt-plaza-card').evaluateAll(cards => cards.map(card => ({
  id: card.dataset.pptStudent,
  label: card.getAttribute('aria-label'),
  marks: [...card.querySelectorAll('.ppt-plaza-mark')].map(mark => [mark.className.replace(/.*ppt-plaza-mark--/, ''), mark.title]),
  balance: card.querySelector('.ppt-plaza-card__balance')?.textContent ?? null,
  done: card.querySelector('.ppt-plaza-card__done--all') ? 'all' : (card.querySelector('.ppt-plaza-card__done')?.textContent ?? null),
})))

const MARK_TONES = { overdue: ['overdue', '欠交'], homeStudy: ['home', '在家自學'], pending: ['pending', '待送'], proposal: ['proposal', '學生點收待確認'] }

function expectCardsMatch(shown, plaza) {
  const cards = [...plaza.squads.flatMap(squad => squad.cards), ...plaza.unassigned, ...plaza.homeStudy, ...plaza.departed]
  for (const view of shown) {
    const card = cards.find(item => item.studentId === view.id)
    expect(view.label, view.id).toBe(card.label)
    expect(view.marks, view.id).toEqual(Object.entries(MARK_TONES).filter(([key]) => card.markers[key]).map(([, tone]) => tone))
    expect(view.balance, view.id).toBe(card.balance)
    expect(view.done, view.id).toBe(card.progress === null ? null : card.progress.complete ? 'all' : `${card.progress.done}/${card.progress.total}`)
  }
}

test('卡上的值：完成數與打勾、餘額徽章（三種匯率、0 不顯示、預設與自訂貨幣）、待送、學生點收待確認、欠交、在家自學，畫面和純函式相同', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const mirror = new Mirror()
  // 今天兩份：1、2 號都準時（打勾）；3 號補交與缺交（1/2）；其餘待收。
  // 過期一份：1–3 號準時、4 號缺交（欠交），其餘不參與（不算欠交）。
  const seeded = await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([
    { counts: { on_time: 2, makeup: 1 } }, { counts: { on_time: 2, missing: 1 } },
  ]))
  mirror.seeded(seeded)
  mirror.seeded(await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([{ dueOn: '2020-01-01', counts: { on_time: 3, missing: 1, inactive: 21 } }])))
  const task = seeded.tasks[0].key.task_id
  const ids = await page.evaluate(async ([taskId, seven]) => {
    const { plaza, workPage } = window.__pptTest
    return {
      pending: await workPage.setSubmissionStatus({ taskId, studentId: seven, status: 'late' }),
      proposal: await plaza.addConfirmation({ seat: 9, taskId }),
      home: await plaza.updateStudent(10, { enrollment_status: 'home_study' }),
    }
  }, [task, studentIdOf(7)])
  expect(ids.home).toBe(studentIdOf(10))
  mirror.setStatus(task, 7, 'late', ids.pending)
  mirror.confirmation(ids.proposal, { seat: 9, taskId: task })
  mirror.student(10, { enrollment_status: 'home_study' })
  await page.getByRole('button', { name: /^在家自學 1 人/ }).click()
  await expect(page.locator('.ppt-plaza-folded .ppt-plaza-card')).toHaveCount(1)
  expectCardsMatch(await cardValues(page), mirror.plaza(seeded.date))

  // 抽查每一種都真的出現了
  const shown = await cardValues(page)
  const byId = Object.fromEntries(shown.map(view => [view.id, view]))
  expect(byId[studentIdOf(1)]).toMatchObject({ done: 'all', balance: '1🍪' })
  expect(byId[studentIdOf(3)]).toMatchObject({ done: '1/2', balance: '4🐟' })
  expect(byId[studentIdOf(4)]).toMatchObject({ balance: '90💎' })
  expect(byId[studentIdOf(4)].marks).toContainEqual(['overdue', '欠交'])
  expect(byId[studentIdOf(8)].balance).toBeNull()
  expect(byId[studentIdOf(7)].marks).toContainEqual(['pending', '待送'])
  expect(byId[studentIdOf(9)].marks).toContainEqual(['proposal', '學生點收待確認'])
  expect(byId[studentIdOf(10)]).toMatchObject({ done: null, marks: [['home', '在家自學']] })

  // 自訂貨幣：匯率與圖示照設定列
  const currency = { base: { icon: '⭐', name: '星星' }, tier1: { icon: '🐚', rate: 50, name: '貝殼' }, tier2: { icon: '💰', rate: 500, name: '錢袋' } }
  await page.evaluate(value => window.__pptTest.plaza.setCurrency(value), currency)
  mirror.upsert('setting', { key: 'currency' }, { value: currency })
  await expect(page.locator(`[data-ppt-student="${studentIdOf(4)}"] .ppt-plaza-card__balance`)).toHaveText('1🐚')
  expectCardsMatch(await cardValues(page), mirror.plaza(seeded.date))
  expect(pageErrors).toEqual([])
})

test('讀的是預估結果：建一筆改繳交狀態的待送後，那一位的卡出現待送標記、完成數改成預估後的值，那一隊的百分比與六格跟著變；讀到之前不先出現 0', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 900 })
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.plaza))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  // 先在地圖頁造好作業，再記下切到工作畫面後每一次畫面變動時看得到的數字
  const mirror = new Mirror()
  const seeded = await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([{ counts: { on_time: 3, missing: 1 } }]))
  mirror.seeded(seeded)
  await page.evaluate(() => {
    window.__plazaSnapshots = []
    new MutationObserver(() => {
      const plaza = document.querySelector('.ppt-plaza')
      if (!plaza) return
      window.__plazaSnapshots.push({
        tiles: [...plaza.querySelectorAll('.ppt-plaza-tile__number')].map(element => element.textContent),
        pct: [...plaza.querySelectorAll('.ppt-plaza-squad__pct')].map(element => element.textContent),
        cards: plaza.querySelectorAll('.ppt-plaza-card').length,
      })
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
  const snapshots = await page.evaluate(() => window.__plazaSnapshots)
  const expected = mirror.plaza(seeded.date)
  const firstWithTiles = snapshots.find(snapshot => snapshot.tiles.length > 0)
  expect(firstWithTiles.tiles).toEqual(['3', '0', '22', '0', '21', '0'])
  expect(firstWithTiles.pct[0]).toBe(`${expected.squads[0].percent}%`)
  for (const snapshot of snapshots) {
    if (snapshot.tiles.length === 0) expect(snapshot.cards, '數字出來之前沒有卡片').toBe(0)
    else expect(snapshot.tiles).toEqual(firstWithTiles.tiles)
  }

  const fourth = `[data-ppt-student="${studentIdOf(4)}"]`
  await expect(page.locator(`${fourth} .ppt-plaza-card__done`)).toHaveText('0/1')
  await expect(page.locator('[data-ppt-squad="A"] .ppt-plaza-squad__pct')).toHaveText('75%')
  const opId = await page.evaluate(([taskId, studentId]) => window.__pptTest.workPage.setSubmissionStatus({ taskId, studentId, status: 'on_time' }),
    [seeded.tasks[0].key.task_id, studentIdOf(4)])
  mirror.setStatus(seeded.tasks[0].key.task_id, 4, 'on_time', opId)
  await expect(page.locator(`${fourth} .ppt-plaza-mark--pending`)).toHaveCount(1)
  await expect(page.locator(`${fourth} .ppt-plaza-card__done--all`)).toHaveCount(1)
  await expect(page.locator('[data-ppt-squad="A"] .ppt-plaza-squad__pct')).toHaveText('100%')
  await expect(page.locator('[data-ppt-squad="A"] .ppt-plaza-allok')).toHaveCount(1)
  await expectTiles(page, mirror.plaza(seeded.date).counts)
  expectCardsMatch(await cardValues(page), mirror.plaza(seeded.date))
})

const areaOrder = page => page.locator('.ppt-plaza__title, .ppt-plaza-squad, .ppt-plaza-unassigned, .ppt-plaza-fold').evaluateAll(elements => elements.map(element => ({
  name: element.matches('.ppt-plaza-squad') ? element.dataset.pptSquad : element.matches('.ppt-plaza-fold') ? element.textContent : element.className,
  y: element.getBoundingClientRect().y,
})))
const seatsIn = area => area.locator('.ppt-plaza-card').evaluateAll(cards => cards.map(card => Number(card.querySelector('.ppt-plaza-card__seat').textContent)))

test('分區與收合：由上到下是標題列、A 到 F、待分配、在家自學、轉出與封存；改在學狀態與小隊後各區人數跟著變、依座號排；收合列滑鼠與鍵盤都能開關', async ({ page }) => {
  const pageErrors = await openWorkPage(page)
  const before = await areaOrder(page)
  expect(before.map(item => item.name)).toEqual(['ppt-plaza__title', 'A', 'B', 'C', 'D', 'E', 'F', 'ppt-plaza-unassigned', '在家自學 0 人', '轉出與封存 0 人'])
  for (let index = 1; index < before.length; index++) expect(before[index].y).toBeGreaterThan(before[index - 1].y)
  await expect(page.locator('.ppt-plaza-unassigned__count')).toHaveText('1 人')

  await page.evaluate(async () => {
    const { plaza } = window.__pptTest
    await plaza.updateStudent(6, { enrollment_status: 'home_study' })
    await plaza.updateStudent(2, { enrollment_status: 'transferred' })
    await plaza.updateStudent(11, { enrollment_status: 'archived' })
    await plaza.updateStudent(3, { group_key: null })
    await plaza.updateStudent(25, { group_key: 'A' })
  })
  await expect(page.locator('.ppt-plaza-unassigned__count')).toHaveText('1 人')
  expect(await seatsIn(page.locator('.ppt-plaza-unassigned'))).toEqual([3])
  expect(await seatsIn(page.locator('[data-ppt-squad="A"]'))).toEqual([1, 4, 25])
  expect(await seatsIn(page.locator('[data-ppt-squad="B"]'))).toEqual([5, 7, 8])
  expect(await seatsIn(page.locator('[data-ppt-squad="C"]'))).toEqual([9, 10, 12])
  const home = page.locator('.ppt-plaza-fold', { hasText: '在家自學' })
  const departed = page.locator('.ppt-plaza-fold', { hasText: '轉出與封存' })
  await expect(home).toHaveText('在家自學 1 人')
  await expect(departed).toHaveText('轉出與封存 2 人')
  for (const fold of [home, departed]) await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.ppt-plaza-folded')).toHaveCount(0)

  // 滑鼠、Enter、空白鍵各開一次、關一次
  for (const how of ['滑鼠', 'Enter', '空白鍵']) {
    for (const [fold, open] of [[departed, 'true'], [departed, 'false']]) {
      if (how === '滑鼠') await fold.click()
      else { await fold.focus(); await page.keyboard.press(how === 'Enter' ? 'Enter' : 'Space') }
      await expect(fold, `${how}`).toHaveAttribute('aria-expanded', open)
    }
  }
  await departed.click()
  await home.click()
  await expect(page.locator('.ppt-plaza-folded')).toHaveCount(2)
  expect(await seatsIn(page.locator('.ppt-plaza-folded').nth(0))).toEqual([6])
  expect(await seatsIn(page.locator('.ppt-plaza-folded').nth(1))).toEqual([2, 11])
  for (const fold of [home, departed]) {
    await expect(fold).toHaveAttribute('aria-expanded', 'true')
    const controls = await fold.getAttribute('aria-controls')
    await expect(page.locator(`[id="${controls}"]`)).toHaveClass('ppt-plaza-folded')
  }

  // 展開後的卡：虛線外框、淡底、旗色窄條用不屬於任何小隊的那一色；在家自學有標記；沒有完成數與欠交
  const resolved = await page.evaluate(() => {
    const probe = document.createElement('div')
    document.body.append(probe)
    probe.style.cssText = 'background-color: var(--ppt-na-bg); box-shadow: inset 4px 0 0 var(--ppt-flag-none), var(--ppt-v4-sh-card); border: 1px dashed var(--ppt-v4-unassigned-line)'
    const style = getComputedStyle(probe)
    const out = { background: style.backgroundColor, shadow: style.boxShadow, line: style.borderTopColor }
    probe.remove()
    return out
  })
  const folded = await page.locator('.ppt-plaza-folded .ppt-plaza-card').evaluateAll(cards => cards.map(card => {
    const style = getComputedStyle(card)
    return { border: style.borderTopStyle, background: style.backgroundColor, shadow: style.boxShadow,
      marks: [...card.querySelectorAll('.ppt-plaza-mark')].map(mark => mark.title), done: card.querySelectorAll('.ppt-plaza-card__done').length }
  }))
  await page.mouse.move(0, 0)
  for (const card of folded) expect(card).toMatchObject({ border: 'dashed', background: resolved.background, shadow: resolved.shadow, done: 0 })
  expect(folded.map(card => card.marks)).toEqual([['在家自學'], [], []])
  const homeIcon = await page.locator('.ppt-plaza-folded .ppt-plaza-mark--home .ppt-icon').evaluate(element => element.getBoundingClientRect().toJSON())
  expect(homeIcon).toMatchObject({ width: 16, height: 16 })
  expect(await page.locator('.ppt-plaza-folded').first().evaluate(element => [getComputedStyle(element).borderTopStyle, getComputedStyle(element).borderTopColor]))
    .toEqual(['dashed', resolved.line])
  // 待分配的卡也用不屬於任何小隊的那一色
  expect(await page.locator('.ppt-plaza-unassigned .ppt-plaza-card').evaluate(card => getComputedStyle(card).boxShadow)).toBe(resolved.shadow)
  expect(pageErrors).toEqual([])
})

test('待分配 0 人時仍顯示，只有「新增村民」那一格', async ({ page }) => {
  await openWorkPage(page)
  await page.evaluate(() => window.__pptTest.plaza.updateStudent(25, { enrollment_status: 'home_study' }))
  await expect(page.locator('.ppt-plaza-unassigned__count')).toHaveText('0 人')
  const cells = await page.locator('.ppt-plaza-unassigned .ppt-plaza-grid > *').evaluateAll(elements => elements.map(element => element.className))
  expect(cells).toEqual(['ppt-plaza-add'])
  await expect(page.locator('.ppt-plaza-add')).toHaveText('新增村民')
})
