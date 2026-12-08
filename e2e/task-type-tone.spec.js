import process from 'node:process'
import { expect, test } from '@playwright/test'
import { controlHitArea } from './appearance-hit-area.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const palette = [
  ['作業', 'rgb(122, 184, 211)'], ['訂正', 'rgb(180, 222, 195)'], ['攜帶物品', 'rgb(255, 246, 204)'],
  ['考試', 'rgb(240, 233, 248)'], ['通知單', 'rgb(255, 173, 173)'], ['回條', 'rgb(203, 230, 224)'],
]
// 共用.css 15～24、36～39 行。
const labels = [
  ['rgb(234, 243, 250)', 'rgb(43, 110, 158)'],
  ['rgb(234, 246, 238)', 'rgb(47, 125, 82)'],
  ['rgb(255, 244, 230)', 'rgb(166, 95, 18)'],
  ['rgb(242, 237, 250)', 'rgb(107, 79, 160)'],
  ['rgb(255, 239, 239)', 'rgb(185, 56, 58)'],
  ['rgb(229, 244, 241)', 'rgb(44, 122, 110)'],
]
const title = index => `測試${String(index + 1).padStart(2, '0')}`
const button = (root, name) => root.getByRole('button', { name, exact: true })

test.use({ timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

async function enter(page, width = 1180) {
  const web = new URL(`http://127.0.0.1:${process.env.PPT_E2E_WEB_PORT}`)
  const backend = new URL(process.env.PPT_BACKEND_ORIGIN)
  expect(web.hostname).toBe('127.0.0.1')
  expect(backend.hostname).toBe('127.0.0.1')
  await page.clock.setFixedTime(new Date('2026-11-30T04:00:00Z'))
  await page.setViewportSize({ width, height: width === 390 ? 844 : 820 })
  await page.goto(web.origin)
  await page.waitForFunction(() => Boolean(window.__pptTest?.board))
  await page.evaluate(async ({ types, width }) => {
    const { demoClass, board, shell } = window.__pptTest
    await demoClass.enter()
    const rows = [{ entity: 'setting', key: { key: 'taskTypes' }, rev: 1, value: { value: types } }]
    for (const [due, prefix] of [['2026-11-30', 'today'], ['2026-11-29', 'history']]) {
      for (const [index, type] of types.entries()) {
        const name = `測試${String(index + 1).padStart(2, '0')}`
        rows.push({ entity: 'task', key: { task_id: `${prefix}-${index}` }, rev: 1,
          value: { title: name, task_type: type, due_on: due, published_on: '2026-11-28', voided: false } })
      }
    }
    await board.loadConfirmed({ rows })
    shell.navigate(width === 390 ? 'map' : 'work')
  }, { types: palette.map(([name]) => name), width })
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
}

async function shot(page, name) {
  const directory = process.env.PPT_TASK_TYPE_SHOT_DIR
  if (directory) await page.screenshot({ path: `${directory}/${name}.png`, animations: 'disabled' })
}

for (const width of [1180, 390]) {
  test(`${width} 任務類型單一色塊、平面刪除鍵與鍵盤確認`, async ({ page }) => {
    await enter(page, width)
    if (width === 390) await page.locator('[data-ppt-map-list-function="settings"]').click()
    else {
      await revealWorkFunctions(page)
      await button(page, '村莊設定').click()
    }
    const dialog = page.getByRole('dialog', { name: '村莊設定' })
    const section = dialog.locator('section').filter({ has: page.getByRole('heading', { name: '任務類型', exact: true }) })
    const chips = section.locator('.ppt-settings__chip')
    await expect(chips).toHaveCount(palette.length)
    for (const [index, [name]] of palette.entries()) {
      const [color, ink] = labels[index]
      const chip = chips.nth(index)
      await expect(chip.getByText(name, { exact: true })).toBeVisible()
      await expect(chip).toHaveCSS('background-color', color)
      await expect(chip).toHaveCSS('color', ink)
      const remove = button(chip, `刪除任務類型：${name}`)
      await expect(chip.getByRole('button')).toHaveCount(1)
      await expect(remove.locator('svg')).toBeVisible()
      await expect(remove).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await expect(remove).toHaveCSS('box-shadow', 'none')
      await expect(remove).toHaveCSS('border-bottom-width', '0px')
      const [face, hit] = await Promise.all([chip.boundingBox(), remove.boundingBox()])
      const hitArea = await remove.evaluate(controlHitArea)
      // 基準可點範圍（12/8 晚修訂）：補到 44 見方，延伸止於色塊外框。
      const needed = (44 - hit.width) / 2
      const left = hit.x - face.x
      const right = face.x + face.width - hit.x - hit.width
      expect(hitArea.width).toBe(hit.width + Math.min(needed, left) + Math.min(needed, right))
      expect(hitArea.height).toBe(Math.min(44, face.height))
      expect(hit.x).toBeGreaterThanOrEqual(face.x)
      expect(hit.y).toBeGreaterThanOrEqual(face.y)
      expect(hit.x + hit.width).toBeLessThanOrEqual(face.x + face.width)
      expect(hit.y + hit.height).toBeLessThanOrEqual(face.y + face.height)
    }
    const remove = button(chips.first(), '刪除任務類型：作業')
    await dialog.getByLabel('村長姓名').focus()
    for (const name of ['顯示', '刪除任務類型：作業']) {
      await page.keyboard.press('Tab')
      await expect(button(dialog, name)).toBeFocused()
    }
    await expect(remove).toHaveCSS('outline-style', 'solid')
    expect(await remove.evaluate(element => parseFloat(getComputedStyle(element).outlineWidth))).toBeGreaterThanOrEqual(2)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alertdialog', { name: '刪除任務類型「作業」？' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(remove).toBeFocused()
    if (process.env.PPT_TASK_TYPE_SHOT_DIR) await remove.blur()
    await section.scrollIntoViewIfNeeded()
    await shot(page, `settings-${width}`)
    if (width === 1180 && process.env.PPT_TASK_TYPE_SHOT_DIR) {
      await page.addStyleTag({ content: 'html { filter: grayscale(1); }' })
      await shot(page, 'settings-1180-grayscale')
    }
  })
}

test('今日任務卡窄條跟隨任務類型', async ({ page }) => {
  await enter(page)
  for (const [index, [name]] of palette.entries()) {
    const card = page.locator('.ppt-today-card').filter({ has: page.getByText(title(index), { exact: true }) })
    const label = card.locator('.ppt-today-card__type')
    await expect(label).toHaveText(name)
    await expect(label).toHaveCSS('background-color', labels[index][0])
    await expect(label).toHaveCSS('color', labels[index][1])
  }
  await shot(page, 'today-1180')
})

test('任務總覽只在選中類型時套用對應底色', async ({ page }) => {
  await enter(page)
  await button(page, '任務總覽').click()
  const filters = page.getByRole('dialog', { name: '任務總覽' }).getByRole('group', { name: '篩選' })
  const all = button(filters, '全部 12')
  const work = button(filters, '作業 2')
  const exam = button(filters, '考試 2')
  await expect(work).not.toHaveCSS('background-color', palette[0][1])
  await work.click()
  await expect(work).toHaveAttribute('aria-pressed', 'true')
  await expect(work).toHaveCSS('background-color', palette[0][1])
  await exam.click()
  await expect(exam).toHaveCSS('background-color', palette[3][1])
  await expect(work).not.toHaveCSS('background-color', palette[0][1])
  await expect(all).toHaveAttribute('aria-pressed', 'false')
  await shot(page, 'overview-1180')
})

test('村莊歷史選取類型後上色且全部保留原色', async ({ page }) => {
  await enter(page)
  await revealWorkFunctions(page)
  await button(page, '村莊歷史').click()
  const dialog = page.getByRole('dialog', { name: '村莊歷史' })
  await dialog.getByRole('button', { name: '過期任務', exact: true }).click()
  const filter = dialog.getByLabel('任務類型')
  await expect(filter).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await filter.selectOption('回條')
  await expect(filter).toHaveCSS('background-color', palette[5][1])
  await expect(dialog.locator('[data-history-card]')).toHaveCount(1)
  await filter.selectOption('')
  await expect(filter).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(dialog.locator('[data-history-card]')).toHaveCount(6)
})
