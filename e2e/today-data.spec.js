import { expect, test } from '@playwright/test'
import { buildTodayTasks, nextDay } from '../src/revamp/today/today-model.js'

// 今日任務卡上的值：經測試入口造出各種情況，畫面上每張卡的作業名與第二行和純函式的結果相同；
// 讀的是預估結果（老師剛改、還沒送出的也算），作業列有還沒送到的變更時那張卡帶待送標記。全程不重新載入頁面。
const READY = '.ppt-app[data-app-status="ready"]'
const CARD = '.ppt-today-card'

async function enterClass(page) {
  await page.setViewportSize({ width: 1180, height: 820 })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.today && window.__pptTest?.workPage && window.__pptTest?.plaza))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  return pageErrors
}

async function goToWork(page) {
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
}

const shownCards = page => page.locator(CARD).evaluateAll(cards => cards.map(card => ({
  taskId: card.dataset.pptTask,
  title: card.querySelector('.ppt-today-card__name').textContent,
  detail: card.querySelector('.ppt-today-card__detail').textContent,
  queued: card.querySelector('.ppt-today-card__queued') !== null,
  label: card.querySelector('.ppt-today-card__body').getAttribute('aria-label'),
})))

test('卡上的值：明天截止與作廢的不出現、照發布日排、作業名接頁碼、在家自學與轉出的不算、沒有繳交列算待收、請假免交不參與不進分母、補交算完成；和純函式的結果相同', async ({ page }) => {
  const pageErrors = await enterClass(page)
  await goToWork(page)
  const seeded = await page.evaluate(async () => {
    const { workPage, today, plaza } = window.__pptTest
    const day = new Date()
    day.setDate(day.getDate() + 1)
    const tomorrow = [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-')
    const result = await workPage.seedTodayTasks([
      { title: '數學習作', counts: { on_time: 5, late: 2, makeup: 2, pending: 1, missing: 2, leave: 1, exempt: 1, inactive: 2, none: 3 } },
      { title: '國語習作', counts: { on_time: 10 } },
      { title: '明天的作業', dueOn: tomorrow },
      { title: '作廢的作業', voided: true },
    ])
    const [math, chinese] = result.tasks
    await today.setTaskFields({ taskId: math.key.task_id, changes: { page_text: 'p.12', published_on: '2026-11-22' } })
    await today.setTaskFields({ taskId: chinese.key.task_id, changes: { page_text: null, published_on: '2026-11-20' } })
    await plaza.updateStudent(23, { enrollment_status: 'home_study' })
    await plaza.updateStudent(24, { enrollment_status: 'transferred' })
    return result
  })
  await expect(page.locator(CARD)).toHaveCount(2)

  // 預期值：同一批列經純函式算（作業列的頁碼與發布日、兩位村民的在學狀態照上面改過）。
  const [math, chinese, tomorrow, voided] = seeded.tasks
  expect(tomorrow.value.due_on).toBe(nextDay(seeded.date))
  const tasks = [
    { ...math, value: { ...math.value, page_text: 'p.12', published_on: '2026-11-22' } },
    { ...chinese, value: { ...chinese.value, page_text: null, published_on: '2026-11-20' } },
    tomorrow, voided,
  ]
  const students = seeded.students.map(student => {
    const status = { 23: 'home_study', 24: 'transferred' }[student.value.seat_number]
    return status ? { ...student, value: { ...student.value, enrollment_status: status } } : student
  })
  const expected = buildTodayTasks({ rows: [...tasks, ...students, ...seeded.submissions], date: seeded.date })
  const shown = await shownCards(page)
  expect(shown.map(card => [card.title, card.detail])).toEqual(expected.cards.map(card => [card.title, card.detail]))
  expect(shown.map(card => card.label)).toEqual(expected.cards.map(card => card.label))

  // 逐條對照：國語習作發布得早排前面、沒有頁碼；數學習作接頁碼。
  // 數學習作：在學 23 人（座號 23 在家自學、24 轉出不算）；待收 = 座號 10（待收）+ 17 到 19（沒有繳交列）+ 20、21、22、25 = 8；
  // 完成 = 準時 5 + 遲交 2 + 補交 2 = 9；分母 = 23 − 請假 1 − 免交 1 − 不參與 2 = 19。
  expect(shown.map(card => card.title)).toEqual(['國語習作', '數學習作 p.12'])
  expect(shown[1].detail).toBe('截止今天｜待收 8｜完成 9/19')
  expect(shown[0].detail).toBe('截止今天｜待收 13｜完成 10/23')
  await expect(page.locator(`${CARD} .ppt-today-card__name`, { hasText: /明天的作業|作廢的作業/ })).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('讀的是預估結果：改作業名的待送讓那張卡換名字並帶待送標記、作廢的待送讓卡不見、改繳交狀態的待送讓人數跟著變（卡上不帶待送）；讀到之前不先出現任務卡或 0；全程不重新載入', async ({ page }) => {
  const pageErrors = await enterClass(page)
  const seeded = await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks([
    { title: '數學習作', counts: { on_time: 20 } }, { title: '國語習作', counts: { on_time: 20 } }, { title: '社會習作', counts: { on_time: 20 } },
  ]))
  const [first, second, third] = seeded.tasks.map(task => task.key.task_id)

  // 切到工作畫面前開始記第二欄的每一次變化：讀到之前只有標題列與停用的「發布新任務」，任務卡一出現就是最後的值。
  await page.evaluate(() => {
    window.__todaySnapshots = []
    window.__notReloaded = true
    new MutationObserver(() => {
      const column = document.querySelector('[data-ppt-work-col="2"]')
      if (!column) return
      window.__todaySnapshots.push({
        text: column.textContent,
        cards: column.querySelectorAll('.ppt-today-card').length,
        disabled: column.querySelector('.ppt-today__publish')?.disabled ?? null,
      })
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await goToWork(page)
  await expect(page.locator(CARD)).toHaveCount(3)
  const snapshots = await page.evaluate(() => window.__todaySnapshots)
  expect(snapshots.length).toBeGreaterThan(0)
  expect(snapshots[0], '第一次畫出第二欄').toEqual({ text: '今日任務發布新任務', cards: 0, disabled: true })
  for (const snapshot of snapshots) {
    if (snapshot.cards === 0) expect(snapshot.text, '讀到之前沒有數字').toBe('今日任務發布新任務')
    else expect(snapshot.cards, '任務卡一出現就是 3 張').toBe(3)
  }
  const sync = page.locator('[data-sync-kind]')
  await expect(sync).toHaveAttribute('data-sync-kind', 'ok')

  await page.evaluate(taskId => window.__pptTest.today.pendTaskUpdate({ taskId, changes: { title: '改過的作業' } }), second)
  await expect(page.locator(`${CARD}[data-ppt-task="${second}"] .ppt-today-card__name`)).toHaveText('改過的作業')
  await expect(sync).toHaveAttribute('data-sync-kind', 'q')
  const queuedOf = async () => Object.fromEntries((await shownCards(page)).map(card => [card.taskId, [card.title, card.queued]]))
  expect(await queuedOf()).toEqual({ [first]: ['數學習作', false], [second]: ['改過的作業', true], [third]: ['社會習作', false] })
  await expect(page.locator(`${CARD}[data-ppt-task="${second}"] .ppt-today-card__queued`)).toHaveAttribute('title', '待送')

  await page.evaluate(taskId => window.__pptTest.today.pendTaskVoid({ taskId }), third)
  await expect(page.locator(CARD)).toHaveCount(2)
  await expect(page.locator(`${CARD}[data-ppt-task="${third}"]`)).toHaveCount(0)

  const target = seeded.submissions.find(row => row.key.task_id === first && row.value.status === 'pending')
  await expect(page.locator(`${CARD}[data-ppt-task="${first}"] .ppt-today-card__detail`)).toHaveText('截止今天｜待收 5｜完成 20/25')
  await page.evaluate(input => window.__pptTest.workPage.setSubmissionStatus(input), { taskId: first, studentId: target.key.student_id, status: 'on_time' })
  await expect(page.locator(`${CARD}[data-ppt-task="${first}"] .ppt-today-card__detail`)).toHaveText('截止今天｜待收 4｜完成 21/25')
  expect(await queuedOf()).toEqual({ [first]: ['數學習作', false], [second]: ['改過的作業', true] })

  expect(await page.evaluate(() => window.__notReloaded)).toBe(true)
  expect(pageErrors).toEqual([])
})
