import { expect, test } from '@playwright/test'
import { enter, studentIdOf } from './passport-fixture.js'

const assignment = '合成自然觀察記錄練習作業'
const pupil = '晨曦松果'
const card = (page, seat) => page.locator(`[data-checkin-student="${studentIdOf(seat)}"]`)
const mark = locator => locator.locator('.ppt-checkin-card__mark')

test.use({ timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })

export async function startCheckin(page) {
  await enter(page, { rows: [], effects: [], operations: [] })
  const taskId = await page.evaluate(async ({ assignment, pupil }) => {
    const { studentMode, plaza, workPage } = window.__pptTest
    await plaza.updateStudent(1, { name: pupil })
    const { submissions, tasks } = await workPage.seedTodayTasks([{ title: assignment }])
    await studentMode.writeRows([
      { ...submissions[5], rev: submissions[5].rev + 1, value: { ...submissions[5].value, status: 'on_time' } },
      { entity: 'setting', key: { key: 'currency' }, rev: 3, value: { value: { base: { name: '星星幣' } } } },
      { entity: 'rule', key: { rule_id: '合成缺交扣分' }, rev: 3,
        value: { kind: 'event', event: 'submission.missing', disabled: false, amount: -10 } },
      { entity: 'rule', key: { rule_id: '合成遲交扣分' }, rev: 3,
        value: { kind: 'event', event: 'submission.late', disabled: false, amount: -5 } },
    ])
    return tasks[0].key.task_id
  }, { assignment, pupil })
  await page.locator('.ppt-today-card__body').filter({ hasText: assignment }).click()
  return taskId
}

for (const [width, height] of [[1920, 1080], [1830, 974], [1180, 820]]) {
  test(`${width}×${height} 老師點收卡與完成列依第三欄排版`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await startCheckin(page)
    const root = page.locator('.ppt-checkin')
    const actual = await root.evaluate(node => {
      const first = node.querySelector('.ppt-checkin-card')
      const size = first.getBoundingClientRect()
      const name = first.querySelector('.ppt-checkin-card__name')
      const status = first.querySelector('.ppt-checkin-card__status')
      const footer = node.querySelector('.ppt-checkin-footer').getBoundingClientRect()
      return {
        height: size.height, passport: first.querySelector('.ppt-checkin-card__passport').getBoundingClientRect().width,
        name: [getComputedStyle(name).fontSize, getComputedStyle(name).fontWeight],
        status: [getComputedStyle(status).fontSize, getComputedStyle(status).fontWeight],
        clipped: name.scrollWidth > name.clientWidth,
        columns: getComputedStyle(first.parentElement).gridTemplateColumns.split(' ').length,
        overflow: [document.documentElement, node].map(element => element.scrollWidth - element.clientWidth),
        firstScreen: [...node.querySelectorAll('.ppt-checkin-card')].filter(element => {
          const { top, bottom } = element.getBoundingClientRect()
          return top >= 0 && bottom <= footer.top
        }).length,
      }
    })
    const { firstScreen, ...appearance } = actual
    expect(appearance).toEqual({
      height: 106, passport: 44, name: [width === 1830 ? '14px' : '15px', '700'],
      status: ['13px', '700'], clipped: false, columns: 4, overflow: [0, 0],
    })
    if (width >= 1830) expect(firstScreen).toBe(25)
  })
}

test('每種記成按鈕依選取狀態畫勾，已記與待收卡沿用自身狀態', async ({ page }) => {
  await page.setViewportSize({ width: 1830, height: 974 })
  await startCheckin(page)
  const footer = page.locator('.ppt-checkin-footer')
  const choices = footer.locator('button[data-ppt-status]')
  await expect(choices).toHaveCount(3)
  for (const choice of await choices.all()) {
    const selected = await choice.getAttribute('aria-pressed') === 'true'
    const style = await choice.evaluate(node => {
      const { backgroundColor, borderTopColor, borderTopWidth, boxShadow, fontWeight } = getComputedStyle(node)
      const check = node.querySelector('.ppt-look-sel-check')?.getBoundingClientRect()
      const after = getComputedStyle(node, '::after')
      return { backgroundColor, borderTopColor, borderTopWidth, boxShadow, fontWeight,
        check: check ? [check.width, check.height] : null, diamond: after.transform !== 'none' }
    })
    if (selected) expect(style).toEqual({
      backgroundColor: 'rgb(234, 246, 238)', borderTopColor: 'rgb(47, 125, 82)', borderTopWidth: '2px',
      boxShadow: 'rgba(47, 125, 82, 0.16) 0px 0px 0px 4px, rgba(62, 50, 35, 0.06) 0px 1px 2px 0px',
      fontWeight: '700', check: [16, 16], diamond: false,
    })
    else expect({ width: style.borderTopWidth, check: style.check, diamond: style.diamond })
      .toEqual({ width: '1px', check: null, diamond: false })
  }
  for (const seat of [1, 2, 3]) await mark(card(page, seat)).click()
  await footer.getByRole('button', { name: '遲交', exact: true }).click()
  await mark(card(page, 4)).click()
  await expect(footer.getByText(/^預估扣/u)).toHaveText('預估扣：缺交 3 人 共 30 星星幣、遲交 1 人 共 5 星星幣')
  await expect(mark(card(page, 6))).toHaveAttribute('aria-disabled', 'true')
  const statuses = await page.locator('.ppt-checkin-card').evaluateAll(nodes => [0, 5, 6].map(index => {
    const node = nodes[index]
    const { borderTopWidth, borderTopStyle, boxShadow } = getComputedStyle(node)
    return { borderTopWidth, borderTopStyle, hasShadow: boxShadow !== 'none',
      selected: Boolean(node.querySelector('.ppt-look-is-selected, .ppt-look-sel-check')) }
  }))
  expect(statuses).toEqual([
    { borderTopWidth: '2px', borderTopStyle: 'solid', hasShadow: true, selected: false },
    { borderTopWidth: '1px', borderTopStyle: 'solid', hasShadow: false, selected: false },
    { borderTopWidth: '1px', borderTopStyle: 'solid', hasShadow: true, selected: false },
  ])
})

test('點收結果把作業狀態放在基準村民卡底部', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const taskId = await startCheckin(page)
  await page.getByRole('button', { name: '離開', exact: true }).click()
  await page.evaluate(args => window.__pptTest.checkinResult.show(args), { taskId, title: assignment, count: 20 })
  const root = page.locator('.ppt-work-col--plaza')
  const result = root.locator('.ppt-checkin-result')
  await expect(result).toBeVisible()
  const student = root.locator('.ppt-plaza-card--result').first()
  const appearance = await student.evaluate(node => {
    const { width, height } = node.getBoundingClientRect()
    const status = node.querySelector('.ppt-plaza-card__result-status')
    const { fontSize, fontWeight } = getComputedStyle(status)
    return { width, height, fontSize, fontWeight, atBottom: status.offsetTop > height / 2,
      iconWidth: status.querySelector('svg').getBoundingClientRect().width,
      selected: node.classList.contains('ppt-look-is-selected') }
  })
  expect(appearance).toEqual({
    width: 112, height: 148, fontSize: '13px', fontWeight: '700', atBottom: true, iconWidth: 15, selected: false,
  })
  await expect(result.locator('.ppt-checkin-receipt__counts span')).toHaveText(['19 筆已成立', '0 筆待送', '1 筆沒送成'])
  await expect(result.getByRole('button', { name: '展開逐筆', exact: true })).toBeVisible()
  await expect(result.getByRole('button', { name: '復原這次點收', exact: true })).toBeVisible()
  await expect(result.getByRole('button', { name: '關掉', exact: true })).toBeVisible()
  expect(await result.evaluate(node => node.closest('.ppt-look-panel')?.classList.contains('ppt-plaza'))).toBe(true)
})
