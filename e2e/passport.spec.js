import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { undersizedControls } from './appearance-hit-area.js'
import {
  button, compact, enter, FIRST, itemButton, openCard, passport, queue, revealBackpack, SAMPLE,
  SIZE, student, tab, taskRow, DAY, DEMO_SCOPE, SECOND, NOW,
} from './passport-fixture.js'
import { bank } from './passbook-fixture.js'

test.use({ timezoneId: 'Asia/Taipei' })
const shots = process.env.PPT_PASSPORT_SCREENSHOTS

export async function shot(page, name) {
  if (!shots) return
  await page.screenshot({ path: join(shots, page.viewportSize().width + '-' + name + '.png'), animations: 'disabled' })
}

async function fullShot(page, name) {
  if (!shots) return
  const dialog = passport(page)
  const style = await page.addStyleTag({ content: `
    .ppt-dialog--l:has(.ppt-passport) { height: auto; max-height: none; }
    .ppt-dialog-backdrop:has(.ppt-passport) { position: absolute; bottom: auto; display: block; }
    .ppt-dialog--l:has(.ppt-passport) { margin-inline: auto; }
    .ppt-dialog__body:has(.ppt-passport), .ppt-passport-side, .ppt-passport-main, .ppt-passport-columns { overflow: visible; max-height: none; }
  ` })
  const height = await dialog.evaluate(node => Math.ceil(node.scrollHeight + 40))
  const { width, height: previousHeight } = page.viewportSize()
  await page.setViewportSize({ width, height: Math.max(height, previousHeight) })
  await dialog.screenshot({ path: join(shots, width + '-' + name + '-全內容.png'), animations: 'disabled' })
  await page.setViewportSize({ width, height: previousHeight })
  await style.evaluate(node => node.remove())
}

async function measurements(page, width) {
  const dialog = passport(page)
  const selector = 'button, input:not([type=radio]), select, label:has(input[type=radio])'
  const undersized = await dialog.locator(selector).evaluateAll(undersizedControls)
  return dialog.evaluate((dialog, { selector, undersized, width }) => {
    const targets = [...dialog.querySelectorAll(selector)].filter(element => element.getClientRects().length)
    const controls = targets.map(element => {
      const computed = getComputedStyle(element)
      const { width, height } = element.getBoundingClientRect()
      function luminance(color) {
        const rgb = color.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map(num => num / 255)
        return rgb.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
          .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
      }
      let background = computed.backgroundColor
      for (let node = element.parentElement; background === 'rgba(0, 0, 0, 0)' && node; node = node.parentElement) {
        background = getComputedStyle(node).backgroundColor
      }
      const ls = [luminance(background), luminance(computed.color)].sort((a, b) => b - a)
      return { name: element.getAttribute('aria-label') ?? element.textContent.trim(), width, height,
        font: parseFloat(computed.fontSize), contrast: (ls[0] + 0.05) / (ls[1] + 0.05),
        disabled: element.matches(':disabled, label:has(input:disabled)'), border: computed.borderStyle,
        opacity: Number(computed.opacity), buttonLike: element.matches('button, label:has(input[type=radio])') }
    })
    const containers = [dialog, ...dialog.querySelectorAll('.ppt-dialog__body, .ppt-passport-columns, .ppt-passport-side, .ppt-passport-main')]
    const body = dialog.querySelector('.ppt-dialog__body')
    const style = getComputedStyle(body)
    return { width, height: dialog.getBoundingClientRect().height,
      contentWidth: body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      columns: getComputedStyle(dialog.querySelector('.ppt-passport-columns')).display === 'grid' ? 2 : 1,
      scroll: containers.map(element => [element.className, element.clientWidth, element.scrollWidth]),
      controls, undersized }
  }, { selector, undersized, width })
}

for (const [width, height] of SIZE) {
  test(width + ' 寬固定高度、兩種捲軸、目標尺寸及停用外觀', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await enter(page, { rows: [...SAMPLE, student(1, { name: '測試姓名'.repeat(10), exempt_rules: [{ keyword: '游泳', taskType: '攜帶物品' }] })] })
    await openCard(page)
    const data = []
    for (const scrollbar of [false, true]) {
      if (scrollbar) await page.addStyleTag({ content: '.ppt-passport-columns, .ppt-passport-main, .ppt-passport-side { scrollbar-gutter: stable } ::-webkit-scrollbar { width: 17px; height: 17px }' })
      await revealBackpack(page)
    const tasks = await measurements(page, width)
      await tab(page, '編輯資料').click()
      const editing = await measurements(page, width)
      await page.evaluate(() => window.__pptTest.passport.lock())
      await expect(passport(page).getByText('這個班沒有建成，不能再記')).toHaveCount(1)
      const locked = await measurements(page, width)
      await tab(page, '任務').click()
      const lockedTasks = await measurements(page, width)
      expect(editing.height).toBe(tasks.height)
      for (const part of [tasks, editing, locked, lockedTasks]) {
        expect(part.columns).toBe(width === 390 ? 1 : 2)
        for (const [element, client, scroll] of part.scroll) expect(scroll, element).toBeLessThanOrEqual(client + 1)
        expect(part.undersized).toEqual([])
        expect(part.controls.find(control => control.name === '關閉')).toMatchObject({ width: 32, height: 32 })
        for (const control of part.controls) {
          expect(control.font, control.name).toBeGreaterThanOrEqual(12)
          expect(control.contrast, JSON.stringify(control)).toBeGreaterThanOrEqual(4.5)
          if (control.disabled) {
            expect(control.border, control.name).not.toContain('dashed')
            if (control.buttonLike) expect(control.opacity, control.name).toBe(0.45)
          }
        }
      }
      data.push({ scrollbar, tasks, editing, locked, lockedTasks })
    }
    if (shots) await writeFile(join(shots, '..', '尺寸-' + width + '.json'), JSON.stringify(data, null, 2))
  })
}

test('負積分照實顯示且沒有資產拆分', async ({ page }) => {
  await enter(page, { rows: [...SAMPLE, bank(-13)] })
  await openCard(page)
  await revealBackpack(page)

  const assets = passport(page).locator('.ppt-passport-assets')
  await expect(assets).toBeVisible()
  await expect(assets.locator('.ppt-passport-assets__total :is(dt, dd)')).toHaveText(['積分', '-13'])
  await expect(assets.locator('.ppt-passport-assets__breakdown')).toHaveCount(0)
  await expect(assets).not.toContainText(/[-−](?:0|1)(?!\d)/)
})

test('窄版放大等效重排、前後循環、焦點框與三個分頁', async ({ page }) => {
  await page.setViewportSize({ width: 312, height: 675 })
  await enter(page, { rows: [...SAMPLE, student(1, { name: '測試姓名'.repeat(12) })] })
  await openCard(page)
  const dialog = passport(page)
  const close = button(dialog, '關閉')
  await close.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(button(taskRow(page, 'legacy'), '待收')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await tab(page, '任務').focus()
  const { ring, focusColor } = await tab(page, '任務').evaluate(element => {
    const probe = document.createElement('span')
    probe.hidden = true
    probe.style.color = 'var(--ppt-button-focus)'
    element.parentElement.append(probe)
    const style = getComputedStyle(element)
    const ring = { width: style.outlineWidth, color: style.outlineColor }
    const focusColor = getComputedStyle(probe).color
    probe.remove()
    return { ring, focusColor }
  })
  expect(ring.width).toBe('2px')
  expect(ring.color).toBe(focusColor)
  await page.keyboard.press('ArrowRight')
  await expect(tab(page, '存摺與操作')).toBeFocused()
  await expect(tab(page, '存摺與操作')).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.getByRole('tabpanel', { name: '存摺與操作' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(tab(page, '編輯資料')).toBeFocused()
  await expect(tab(page, '編輯資料')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(tab(page, '任務')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(tab(page, '編輯資料')).toBeFocused()
  await button(dialog, '國語').click()
  await expect(button(dialog, '國語')).toHaveAttribute('aria-pressed', 'true')
  const editing = await measurements(page, 312)
  expect(editing.columns).toBe(1)
  for (const [element, client, scroll] of editing.scroll) expect(scroll, element).toBeLessThanOrEqual(client + 1)
  if (shots) await writeFile(join(shots, '..', '125-percent-reflow.json'), JSON.stringify({ ring, editing }, null, 2))
})

test('護照程式與樣式首次開窗才請求，弱網仍能關閉並回焦', async ({ page }) => {
  const requests = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (/\/assets\/Passport-.*\.(?:js|css)$/.test(pathname)) requests.push(pathname)
  })
  await enter(page)
  expect(requests).toEqual([])
  const device = await page.context().newCDPSession(page)
  await device.send('Network.emulateNetworkConditions', {
    offline: false, latency: 250, downloadThroughput: 125_000, uploadThroughput: 62_500,
  })
  await openCard(page)
  expect(requests).toEqual(expect.arrayContaining([expect.stringMatching(/\.js$/), expect.stringMatching(/\.css$/)]))
  const firstRequests = [...requests]
  await page.keyboard.press('Escape')
  await expect(page.locator('.ppt-plaza-card').first()).toBeFocused()
  await openCard(page)
  expect(requests).toEqual(firstRequests)
  if (shots) await writeFile(join(shots, '..', '弱網請求.json'), JSON.stringify({ latency: 250, requests }, null, 2))
})

for (const [width, height] of SIZE.slice(0, 3)) {
  test(width + ' 寬取證矩陣與巢狀視窗回焦', async ({ page }) => {
    await page.setViewportSize({ width, height })
    await enter(page)
    await openCard(page)
    await shot(page, '任務與歷史')
    await fullShot(page, '任務與歷史')
    const legacy = taskRow(page, 'legacy')
    const before = await queue(page)
    await expect(button(legacy, '缺交')).toBeEnabled()
    await button(legacy, '缺交').click()
    await expect(compact(page)).toHaveCount(0)
    expect(await queue(page)).toEqual(before)
    const exempt = button(legacy, '免交')
    await exempt.click()
    await expect(compact(page)).toHaveAccessibleName('這是舊版留下的紀錄')
    await page.keyboard.press('Escape')
    await expect(exempt).toBeFocused()
    expect(await queue(page)).toEqual(before)
    await expect(button(taskRow(page, 'legacy'), '補交')).toBeEnabled()
    await expect(button(taskRow(page, 'history'), '準時')).toBeEnabled()
    await button(taskRow(page, 'legacy'), '補交').scrollIntoViewIfNeeded()
    await shot(page, '歷史可寫與舊資料')
    await button(passport(page), '批次請假').click()
    await shot(page, '批次請假')
    await page.keyboard.press('Escape')
    await expect(button(passport(page), '批次請假')).toBeFocused()
    await revealBackpack(page)
    await itemButton(page, 'held-a').scrollIntoViewIfNeeded()
    await shot(page, '背包及已使用收合')
    await passport(page).getByRole('button', { name: '展開已使用的道具' }).click()
    await expect(passport(page).getByText('6/7 使用')).toBeVisible()
    await shot(page, '已使用展開')
    await itemButton(page, 'held-a').click()
    await expect(compact(page).getByText(/確定要核銷/)).toBeVisible()
    await shot(page, '核銷確認')
    await page.keyboard.press('Escape')
    await expect(itemButton(page, 'held-a')).toBeFocused()
    await tab(page, '任務').focus()
    await page.keyboard.press('ArrowRight')
    await expect(tab(page, '存摺與操作')).toBeFocused()
    await expect(tab(page, '存摺與操作')).toHaveAttribute('aria-selected', 'true')
    await expect(passport(page).getByRole('tabpanel', { name: '存摺與操作' })).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await expect(tab(page, '編輯資料')).toBeFocused()
    await expect(tab(page, '編輯資料')).toHaveAttribute('aria-selected', 'true')
    const subjects = passport(page).locator('[data-exempt-subject]')
    await expect(subjects).toHaveText(['國語', '數學', '英語', '社會', '自然'])
    await expect(passport(page).locator('[data-exempt-subject][aria-pressed="false"]')).toHaveCount(5)
    await shot(page, '編輯與未選科目')
    for (const name of ['國語', '數學']) await button(passport(page), name).click()
    await shot(page, '編輯多科目')
    await fullShot(page, '編輯多科目')
    await page.keyboard.press('Escape')
    await expect(compact(page)).toContainText('捨棄未儲存的變更？')
    await shot(page, '未存確認')
    await page.keyboard.press('Escape')
    await expect(passport(page).locator('[data-exempt-subject][aria-pressed="true"]')).toHaveText(['國語', '數學'])
    for (const status of ['轉出', '封存']) {
      await passport(page).getByRole('radio', { name: status }).check()
      await button(passport(page), '儲存變更').click()
      await expect(compact(page)).toContainText('確定要' + status)
      await shot(page, status + '確認')
      await button(compact(page), '取消').click()
    }
    await tab(page, '任務').click()
    await button(compact(page), '捨棄變更').click()
    await page.evaluate(() => window.__pptTest.passport.lock())
    await expect(passport(page).getByText('這個班沒有建成，不能再記')).toHaveCount(1)
    await shot(page, '沒有建成任務')
    await fullShot(page, '沒有建成任務')
    await tab(page, '編輯資料').click()
    await shot(page, '沒有建成編輯')
    await fullShot(page, '沒有建成編輯')
    expect((await queue(page)).pending).toEqual([])
    await page.keyboard.press('Escape')

    await page.evaluate(id => window.__pptTest.passport.avatarButton({ studentId: id, title: '1號 測試01' },
      [{ title: '國語習作 p.8', round: 1, status: '要訂正' }, { title: '數學習作 p.10', round: 2, status: '待看' }]), FIRST)
    const avatar = button(page, '點收頭像 1號 測試01')
    await avatar.click()
    await expect(passport(page).getByRole('heading', { name: /訂正清單/ })).toBeVisible()
    await shot(page, '訂正唯讀樣本')
    await page.keyboard.press('Escape')
    await expect(avatar).toBeFocused()

    await page.evaluate(() => window.__pptTest.passport.showDay('2026-11-20'))
    await openCard(page, 3)
    await expect(passport(page).getByText('這一天暫無任務')).toBeVisible()
    await revealBackpack(page)
    await expect(passport(page).getByRole('heading', { name: '道具背包（0）' })).toBeVisible()
    await shot(page, '空任務與空背包')
  })
}

test('編輯批次驗版本串接、座號碰撞、保留裝置草稿與切班清理', async ({ page }) => {
  await enter(page)
  await openCard(page)
  await tab(page, '編輯資料').click()
  const seat = passport(page).getByRole('textbox', { name: '座號' })
  const name = passport(page).getByRole('textbox', { name: '村民姓名' })
  const save = button(passport(page), '儲存變更')
  await seat.fill('2')
  await save.click()
  await expect(passport(page).getByRole('alert')).toHaveText('這個座號已有村民使用。')
  expect((await queue(page)).pending).toEqual([])
  await seat.fill('26')
  await name.fill('測試異動')
  await passport(page).getByRole('radio', { name: '在家自學' }).check()
  await button(passport(page), '國語').click()
  await save.click()
  await expect.poll(async () => (await queue(page)).pending.length).toBe(3)
  const [profile, enroll, subjects] = (await queue(page)).pending
  expect(profile).toMatchObject({ type: 'student.update_profile', expect: { rev: 1 }, payload: { student_id: FIRST, name: '測試異動', seat_number: 26 } })
  expect(enroll).toMatchObject({ type: 'student.set_enrollment', expect: { after_op: profile.op_id }, payload: { student_id: FIRST, enrollment_status: 'home_study' } })
  expect({ type: subjects.type, expect: subjects.expect, payload: subjects.payload }).toEqual({
    type: 'student.set_exempt_subjects', expect: { after_op: enroll.op_id }, payload: { student_id: FIRST, subjects: ['國語'] },
  })
  await name.fill('測試未存')
  await page.evaluate(scope => window.__pptTest.board.enterScope({ ...scope, classId: 'other-scope' }), DEMO_SCOPE)
  await expect(passport(page)).toHaveCount(0)
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), DEMO_SCOPE)
  expect((await queue(page)).pending).toHaveLength(3)
})

test('同名村民依資料鍵分開，讀取缺列保留窗名與關閉焦點，撤銷拒絕返回真任務', async ({ page }) => {
  const original = { op_id: 'original-submission', type: 'submission.set_status',
    payload: { student_id: FIRST, task_id: 'math' }, class_seq: 1, actor_kind: 'teacher', committed_at: NOW, client_time: NOW }
  await enter(page, { rows: [...SAMPLE, student(1, { name: '測試同名' }), student(2, { name: '測試同名' })], operations: [original] })
  await openCard(page)
  await expect(passport(page)).toHaveAccessibleName('1號 測試同名')
  await expect(itemButton(page, 'held-a')).toHaveCount(1)
  const receipt = { op_id: 'undo-submission', code: 'UNDO_CONFLICT', status: 'rejected',
    current: { reason: 'basis_changed', rev: 2, value: { status: 'on_time' } } }
  await page.evaluate(({ op_id, original, receipt }) =>
    window.__pptTest.passport.rejectUndo({ op_id, type: 'op.undo', payload: { target_op_id: original } }, receipt),
  { op_id: receipt.op_id, original: original.op_id, receipt })
  await button(passport(page), '數學習作 p.12 · 這一筆撤不了').click()
  await expect(compact(page)).toHaveAccessibleName('這一筆撤不了')
  await expect(button(compact(page), '去退扣分')).toHaveCount(0)
  await button(compact(page), '去改狀態').click()
  await expect(button(taskRow(page, 'math'), '待收')).toBeFocused()
  await page.keyboard.press('Escape')
  await openCard(page, 2)
  await expect(passport(page)).toHaveAccessibleName('2號 測試同名')
  await expect(itemButton(page, 'held-a')).toHaveCount(0)
  await expect(itemButton(page, 'held-other')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.evaluate(studentId => window.__pptTest.passport.avatarButton({ studentId, title: '測試缺資料' }), SECOND + '-absent')
  const opener = button(page, '點收頭像 測試缺資料')
  await opener.focus()
  await page.keyboard.press('Enter')
  await expect(passport(page)).toHaveAccessibleName('測試缺資料')
  await expect(passport(page).getByText('查不到這位村民的資料。')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  expect((await queue(page)).pending).toEqual([])
})

test('任務七態、未裁決限制、歷史去重、批次請假及未建成競態', async ({ page }) => {
  await enter(page)
  await openCard(page)
  await expect(taskRow(page, 'personal')).toHaveCount(0)
  for (const [status, kind] of [['待收', 'pending'], ['遲交', 'late'], ['缺交', 'missing'], ['免交', 'exempt'], ['補交', 'makeup'], ['請假', 'leave'], ['準時', 'on_time']]) {
    await button(taskRow(page, 'math'), status).click()
    await expect(button(taskRow(page, 'math'), status)).toHaveAttribute('aria-pressed', 'true')
    expect((await queue(page)).pending.at(-1).payload).toEqual({ task_id: 'math', student_id: FIRST, status: kind })
  }
  const { pending } = await queue(page)
  expect(pending[0].expect).toEqual({ rev: 1 })
  for (let index = 1; index < pending.length; index++) expect(pending[index].expect).toEqual({ after_op: pending[index - 1].op_id })
  await button(taskRow(page, 'math'), '準時').click()
  expect((await queue(page)).pending).toHaveLength(7)
  const legacy = taskRow(page, 'legacy')
  await expect(button(legacy, '免交')).toBeEnabled()
  await button(legacy, '免交').click()
  await expect(compact(page)).toHaveAccessibleName('這是舊版留下的紀錄')
  expect((await queue(page)).pending).toHaveLength(7)
  await button(compact(page), '取消').click()
  await expect(button(legacy, '缺交')).toHaveAttribute('aria-pressed', 'true')
  expect((await queue(page)).pending).toHaveLength(7)
  await button(taskRow(page, 'legacy'), '補交').click()
  await expect(taskRow(page, 'legacy')).toHaveCount(0)
  await page.evaluate(() => window.__pptTest.passport.showDay('2026-11-05'))
  await expect(taskRow(page, 'history')).toHaveCount(1)
  await expect(passport(page).getByRole('heading', { name: '11/5 任務' })).toBeVisible()
  await page.evaluate(date => window.__pptTest.passport.showDay(date), DAY)
  await button(passport(page), '批次請假').click()
  await button(compact(page), '請假').click()
  await expect(button(taskRow(page, 'language'), '請假')).toHaveAttribute('aria-pressed', 'true')
  const batch = (await queue(page)).pending.slice(-2)
  expect(new Set(batch.map(op => op.batch_id)).size).toBe(1)
  expect(batch.find(op => op.payload.task_id === 'language').expect).toEqual({ rev: 0 })
  await page.evaluate(() => window.__pptTest.passport.showDay('2026-11-05'))
  await button(passport(page), '批次請假').click()
  await page.evaluate(() => window.__pptTest.passport.lock({ notify: false }))
  await button(compact(page), '請假').click()
  await expect(passport(page).getByText('這個班沒有建成，不能再記')).toHaveCount(1)
  expect((await queue(page)).pending).toHaveLength(10)
})
