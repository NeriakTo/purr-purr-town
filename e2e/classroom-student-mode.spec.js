import { expect, test } from '@playwright/test'
import { NOW } from './passport-fixture.js'

const title = '合成自然觀察記錄練習作業'
const screen = page => page.locator('.ppt-student-mode')

export async function openStudentCheckin(page, { useEntry = false } = {}) {
  await page.clock.setFixedTime(new Date(NOW))
  await page.goto('./?demo=1')
  await page.locator('.ppt-map-topbar').getByRole('button', { name: '進入小鎮', exact: true }).click()
  await page.evaluate(async title => {
    const { plaza, workPage } = window.__pptTest
    await plaza.updateStudent(1, { name: '晨曦松果' })
    await workPage.seedTodayTasks([{ title }])
  }, title)
  if (useEntry) {
    await page.getByRole('button', { name: '學生點收', exact: true }).click()
    const setup = page.getByRole('alertdialog', { name: '先設一組老師密碼', exact: true })
    await setup.getByLabel('老師密碼', { exact: true }).fill('2468')
    await setup.getByLabel('再輸入一次', { exact: true }).fill('2468')
    await setup.getByRole('button', { name: '設好並進入', exact: true }).click()
  } else await page.evaluate(() => window.__pptTest.studentMode.enter())
  await expect(screen(page).getByRole('heading', { name: '學生點收', exact: true })).toBeVisible()
}

for (const [width, height, teams] of [[1920, 1080, 3], [1180, 820, 2]]) {
  test(`${width} 寬學生點收的卡片、隊伍與選取`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openStudentCheckin(page)
    const root = screen(page)
    await expect(root.getByRole('radio', { name: title, exact: true })).toBeChecked()
    await expect(root.getByRole('radio', { name: '缺交', exact: true })).toBeChecked()
    expect(await root.evaluate(node => {
      const groups = [...node.querySelectorAll('.ppt-student-mode__team')]
      const card = groups[0].querySelector('button')
      const style = selector => getComputedStyle(card.querySelector(selector))
      const button = card.getBoundingClientRect()
      const min = node.querySelector('.ppt-student-mode__send')
      return {
        teams: groups.filter(group => group.offsetTop === groups[0].offsetTop).length,
        card: [button.width, button.height, card.classList.contains('ppt-look-is-selected')],
        name: [style('strong').fontSize, style('strong').fontWeight],
        status: [style('.ppt-student-mode__status').fontSize, style('.ppt-student-mode__status').fontWeight],
        avatar: card.querySelector('.ppt-avatar').getBoundingClientRect().width,
        send: [getComputedStyle(min).fontSize, getComputedStyle(min).fontWeight, min.getBoundingClientRect().height],
        overflow: [document.documentElement, node, node.querySelector('.ppt-student-mode__scroll')]
          .map(element => element.scrollWidth - element.clientWidth),
      }
    })).toEqual({
      teams, card: [112, 148, false], name: ['15px', '700'], status: ['13px', '700'],
      avatar: 64, send: ['14px', '700', 32], overflow: [0, 0, 0],
    })
    const intents = root.locator('.ppt-student-mode__intents')
    for (const label of ['缺交', '準時', '遲交', '收回']) {
      await intents.getByRole('radio', { name: label, exact: true }).check()
      await expect(intents.locator('.ppt-look-is-selected')).toHaveCSS('background-color', 'rgb(234, 246, 238)')
      const choices = await intents.locator('label').evaluateAll(nodes => nodes.map(node => {
        const css = getComputedStyle(node)
        const check = node.querySelector('.ppt-look-sel-check')?.getBoundingClientRect()
        return {
          selected: node.querySelector('input').checked, size: [node.offsetHeight, css.fontSize, css.fontWeight],
          border: css.borderTopWidth, background: css.backgroundColor, color: css.borderTopColor,
          shadow: css.boxShadow, mark: check ? [check.width, check.height] : null,
          diamond: getComputedStyle(node, '::after').transform !== 'none',
        }
      }))
      expect(choices.filter(choice => choice.selected)).toEqual([{
        selected: true, size: [56, '18px', '700'], border: '2px', background: 'rgb(234, 246, 238)',
        color: 'rgb(47, 125, 82)', shadow: 'rgba(47, 125, 82, 0.16) 0px 0px 0px 4px, rgba(62, 50, 35, 0.06) 0px 1px 2px 0px',
        mark: [16, 16], diamond: false,
      }])
      expect(choices.filter(choice => !choice.selected).map(({ border, mark, diamond }) => [border, mark, diamond]))
        .toEqual(Array.from({ length: 3 }, () => ['1px', null, false]))
    }
  })
}

test('退出用 440 寬小框，保留老師密碼、取消與還焦', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  await openStudentCheckin(page, { useEntry: true })
  const exit = screen(page).getByRole('button', { name: '退出', exact: true })
  await expect(exit).toHaveAttribute('title', '退出要輸入老師密碼')
  await exit.click()
  const dialog = page.getByRole('alertdialog', { name: '退出學生點收', exact: true })
  await expect(dialog.getByLabel('老師密碼', { exact: true })).toBeVisible()
  await expect(dialog.getByText('請輸入老師密碼', { exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '老師帳號退出', exact: true })).toBeVisible()
  expect(await dialog.evaluate(node => [node.getBoundingClientRect().width, getComputedStyle(node).borderRadius,
    getComputedStyle(node.parentElement).backdropFilter])).toEqual([440, '20px', 'blur(3px)'])
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(exit).toBeFocused()
})
