import { join } from 'node:path'
import process from 'node:process'
import { expect, test } from '@playwright/test'
import { DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'
import { button, enter as enterCommentsFixture, expand, open } from './comments-fixture.js'
import { intercept, storage } from './teacher-entry-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const titles = ['國語習作 第 3 課', '數學習作 p.12']
const day = new Date('2026-11-15T09:00:00+08:00')
const issueValues = ['測試修改01', '測試修改02']

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

async function screenshot(page, name) {
  const dir = process.env.PPT_FOLLOWUP_SHOTS
  if (dir) {
    await page.screenshot({ path: join(dir, `${page.viewportSize().width}-${name}.png`), animations: 'disabled' })
  }
}

for (const [width, height] of [[1180, 820], [390, 844]]) {
  test(`${width} 示範班冷開今日任務與學生點收的作業相同且同序`, async ({ page, context }) => {
    const calls = await intercept(context)
    await page.setViewportSize({ width, height })
    await page.clock.setFixedTime(day)
    await page.goto('./?demo=1')
    await button(page.locator('.ppt-map-topbar'), '進入小鎮').click()
    const cards = page.locator('.ppt-today__list .ppt-today-card__name')
    await expect(cards).toHaveText(titles)
    const teacherTitles = await cards.allTextContents()
    await cards.first().scrollIntoViewIfNeeded()
    await screenshot(page, '示範班冷開今日任務')

    await revealWorkFunctions(page)
    await button(page, '學生點收').click()
    const pin = page.getByRole('alertdialog', { name: '先設一組老師密碼', exact: true })
    await pin.getByLabel('老師密碼', { exact: true }).fill('2468')
    await pin.getByLabel('再輸入一次', { exact: true }).fill('2468')
    await button(pin, '設好並進入').click()
    const tasks = page.getByRole('radiogroup', { name: '今天的作業' })
    await expect(tasks.locator('label')).toHaveText(teacherTitles)

    const student = seat => page.locator(`.ppt-student-mode [data-seat="${seat}"]`)
    for (const [seat, label, result] of [[1, '準時', '準時'], [2, '缺交', '缺交'], [2, '遲交', '遲交'], [1, '收回', '待收']]) {
      await page.getByRole('radio', { name: label, exact: true }).check()
      await student(seat).click()
      await expect(student(seat)).toContainText(result + '，待送')
    }
    await expect(page.locator('.ppt-student-mode__send')).toHaveText('還沒送出 2 位')
    await screenshot(page, '學生點收頂列')
    expect(calls).toEqual([])
  })

  test(`${width} 同一評量面板依序處理拒收，按鈕由兩則更新到消失`, async ({ page }) => {
    await enterCommentsFixture(page, { width })
    for (const [index, value] of issueValues.entries()) {
      // 原操作編號的字典順序刻意和建立順序相反。
      const op_id = index === 0 ? '00000000-0000-4000-8000-000000000002' : '00000000-0000-4000-8000-000000000001'
      await storage(page, 'needsAttention', 'put', undefined, {
        ...DEMO_SCOPE, op_id, code: 'STALE_STATE',
        operation: {
          ...DEMO_SCOPE, op_id, client_seq: index + 1,
          createdAt: day.getTime() + index, client_time: new Date(day.getTime() + index).toISOString(),
          type: 'comment_assessment.save', payload: {
            student_id: studentIdOf(1), semester: '114-2', group_activity: value,
          },
        },
      })
    }

    const root = await open(page)
    await expand(root)
    await root.getByRole('tab', { name: '多元表現' }).click()
    const panel = root.getByRole('tabpanel', { name: '多元表現 測試01' })
    const issues = button(panel, /^要處理 \d+$/)
    await expect(issues).toHaveText(['要處理 2'])
    await issues.scrollIntoViewIfNeeded()
    await screenshot(page, '評量面板單一處理按鈕')

    const detail = page.getByRole('alertdialog', { name: '需要處理', exact: true })
    for (const [index, value] of issueValues.entries()) {
      await expect(issues).toHaveText('要處理 ' + (issueValues.length - index))
      await issues.click()
      await expect(detail).toContainText(value)
      const discard = button(detail, '不改了')
      await expect(discard).toBeFocused()
      await discard.click()
      await expect(detail).toHaveCount(0)
      if (index === 0) await expect(issues).toBeFocused()
    }
    await expect(issues).toHaveCount(0)
  })
}
