import { revealWorkFunctions } from './work-menu-fixture.js'
import { undersizedControls } from './appearance-hit-area.js'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { DEMO_ROWS, DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { button, diff, member, student } from './agent-history-classroom-fixture.js'
import { openRestoreDestination, position } from './agent-history-classroom-restore-fixture.js'

const customObjects = [{ id: 'obj_original', name: '合成書櫃', emoji: '📚' }]
const studentNotice = '1 位村民沒排回，原位置已有人或物件：1號 測試01'
const singleObjectNotice = '1 個物件沒有放在座位表上，原位置已有人：合成書櫃'
const twoObjectNotice = '2 個物件沒有放在座位表上，原位置已有人：合成書櫃、門'
const statuses = dialog => dialog.locator('.ppt-seating__original').getByRole('status')

async function openObjectRestore(page, withBlockedStudent = false) {
  const seats = {
    '0_0': student(2).id,
    ...(withBlockedStudent && { '0_1': student(1).id, '1_1': student(3).id }),
  }
  const changes = [
    diff('objects', { '0_0': 'obj_original', ...(withBlockedStudent && { '0_1': 'door' }) }, {}),
    diff('custom_objects', customObjects, []),
  ]
  if (withBlockedStudent) changes.push({ ...diff('seat', '1_1', '0_1'), student: student(1) })
  const value = { rows: 2, cols: 3, view: 'teacher', seats, objects: {}, custom_objects: [] }
  const seating = { entity: 'seating', key: { class_id: DEMO_SCOPE.classId }, rev: 1, value }
  const state = await openRestoreDestination(page, [member('seating.save', changes)], [...DEMO_ROWS, seating],
    '調整座位表', '座位表')
  return { ...state, seating }
}

test('有人坐的格子不放回物件，關閉只存一次且選單沒有提示', async ({ page }) => {
  const { dialog, root, sent, seating } = await openObjectRestore(page)
  await expect(statuses(dialog)).toHaveCount(0)
  await button(dialog, '排回小野修改前').click()
  const cell = position(dialog, '0_0')
  await expect(cell).toHaveAccessibleName(/2號 測試02/)
  await expect(cell.locator('..').getByRole('button', { name: /^移除座位格物件/ })).toHaveCount(0)
  await expect(statuses(dialog)).toHaveText([singleObjectNotice])
  expect(sent.filter(op => op.type === 'seating.save')).toHaveLength(0)

  await button(dialog, '關閉').click()
  await expect(root).toBeVisible()
  await expect.poll(() => sent.filter(op => op.type === 'seating.save').map(op => op.payload))
    .toEqual([{ ...seating.value, custom_objects: customObjects }])

  await button(root, '關閉').click()
  await revealWorkFunctions(page)
  await page.locator('[data-ppt-function="seating"]:visible').click()
  await expect(cell).toHaveAccessibleName(/2號 測試02/)
  await expect(statuses(dialog)).toHaveCount(0)
})

test('排回前已同格，移除既有物件後仍使用同一句提示', async ({ page }) => {
  const value = {
    rows: 2, cols: 3, view: 'teacher', seats: { '0_0': student(2).id },
    objects: { '0_0': 'obj_original' }, custom_objects: customObjects,
  }
  const seating = { entity: 'seating', key: { class_id: DEMO_SCOPE.classId }, rev: 1, value }
  const changes = [diff('view', 'student', 'teacher')]
  const { dialog } = await openRestoreDestination(page, [member('seating.save', changes)], [...DEMO_ROWS, seating],
    '調整座位表', '座位表')
  await button(dialog, '排回小野修改前').click()
  await expect(statuses(dialog)).toHaveText([singleObjectNotice])
  await expect(position(dialog, '0_0')).toHaveAccessibleName(/2號 測試02/)
})

test('排回遇到版本衝突，重新載入清掉村民與物件兩個提示', async ({ page }) => {
  const { dialog, seating } = await openObjectRestore(page, true)
  await button(dialog, '排回小野修改前').click()
  await expect(statuses(dialog)).toHaveText([studentNotice, twoObjectNotice])

  await page.evaluate(({ scope, row }) => window.__pptTest.board.loadConfirmed({ scope, rows: [row] }),
    { scope: DEMO_SCOPE, row: { ...seating, rev: 2 } })
  await button(dialog, '關閉').click()
  const conflict = page.getByRole('alertdialog', { name: '座位表剛被另一台裝置改過' })
  await button(conflict, '重新載入').click()
  await expect(button(dialog, '排回小野修改前')).toBeEnabled()
  await expect(statuses(dialog)).toHaveCount(0)
})

const forbiddenText = /\b(?:school_year|teacher_name|exempt_rules|seat_number|enrollment_status|group_key|class_id|(?:class|student|group|announcement|seating|batch)\.\w+|STALE_STATE|NOT_UNDOABLE|CLASS_ARCHIVED|enrolled|home_study|transferred|archived|active|white|pale-blue|apricot|mint|cream|light-blue|green|unassigned|blackboard|podium|door|window|trash|broom|bookshelf|cabinet|storage|chair|teacherdesk|\d+_\d+|OP-[\w-]+|obj_\w+|v2:[\w:-]+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\b|#[\da-f]{3,8}\b|合成任意色名/i

for (const [width, height] of [[1440, 900], [1180, 820], [390, 844]]) {
  test(`部分排回的兩行提示符合 ${width}×${height} 尺寸及文字守則`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const { dialog } = await openObjectRestore(page, true)
    await button(dialog, '排回小野修改前').click()
    const notices = statuses(dialog)
    await expect(notices).toHaveText([studentNotice, twoObjectNotice])
    const [above, below] = await Promise.all([notices.first().boundingBox(), notices.last().boundingBox()])
    expect(above.y + above.height).toBeLessThanOrEqual(below.y)

    const metrics = await dialog.evaluate(node => {
      const fontSize = element => Number.parseFloat(getComputedStyle(element).fontSize)
      const notices = [...node.querySelectorAll('.ppt-seating__original [role="status"]')]
      const containers = [document.documentElement, node, ...node.querySelectorAll(
        '.ppt-seating__original, .ppt-seating__body, .ppt-seating__room',
      )]
      return {
        text: node.innerText,
        small: notices.filter(notice => fontSize(notice) < 13).map(notice => notice.textContent),
        overflow: containers.filter(element => element.scrollWidth > element.clientWidth)
          .map(element => element.className || element.tagName),
      }
    })
    expect(metrics.text).not.toMatch(forbiddenText)
    expect(metrics.small).toEqual([])
    expect(await dialog.locator('button').evaluateAll(undersizedControls)).toEqual([])
    expect(metrics.overflow).toEqual([])
    if (process.env.PPT_CLASSROOM_HISTORY_SHOTS) {
      await page.screenshot({
        path: process.env.PPT_CLASSROOM_HISTORY_SHOTS + '/座位表-物件沒放回-' + width + '.png', animations: 'disabled',
      })
    }
  })
}
