import { expect, test } from '@playwright/test'
import { button, DEMO_SCOPE, enter } from './passport-fixture.js'

test.use({ viewport: { width: 1180, height: 820 } })

test('新增村民只在可寫班反白，只能看的班套用共用停用色', async ({ page }) => {
  await enter(page)
  const area = page.locator('.ppt-plaza-unassigned')
  const add = button(area, '新增村民')
  const colors = await add.evaluate(element => {
    const probe = document.createElement('span')
    element.parentElement.append(probe)
    function resolve(variable) {
      probe.style.color = `var(${variable})`
      return getComputedStyle(probe).color
    }
    const values = {
      hover: resolve('--ppt-look-card'),
      edge: resolve('--ppt-look-line-strong'),
      ink: resolve('--ppt-look-text-2'),
      hoverEdge: resolve('--ppt-look-mint'),
    }
    probe.remove()
    return values
  })
  const background = () => add.evaluate(element => getComputedStyle(element).backgroundColor)

  await expect(add).toBeEnabled()
  await page.mouse.move(0, 0)
  expect(await background()).not.toBe(colors.hover)
  await add.hover()
  await expect(add).toHaveCSS('background-color', colors.hover)
  await expect(add).toHaveCSS('border-top-color', colors.hoverEdge)

  await page.mouse.move(0, 0)
  await page.evaluate(scope => window.__pptTest.studentMode.setClassState(
    { classSummary: { status: 'archived' }, classSummaryRev: 8 }, scope,
  ), DEMO_SCOPE)
  await expect(add).toBeDisabled()
  await expect(area.getByRole('status')).toHaveText('這個班已封存，不能再記')
  const beforeHover = await background()
  const disabledStyle = await add.evaluate(element => {
    const { cursor, borderTopStyle, borderTopColor, color } = getComputedStyle(element)
    const iconStroke = getComputedStyle(element.querySelector('svg')).stroke
    return { cursor, borderTopStyle, borderTopColor, color, iconStroke }
  })
  expect.soft(disabledStyle, '停用按鈕的游標、虛線框、文字與圖示').toEqual({
    cursor: 'not-allowed',
    borderTopStyle: 'dashed',
    borderTopColor: colors.edge,
    color: colors.ink,
    iconStroke: colors.ink,
  })
  await expect(add).toHaveCSS('opacity', '0.45')
  expect.soft(beforeHover, '停用按鈕的底色').toBe('rgba(0, 0, 0, 0)')
  await add.hover()
  expect(await add.evaluate(element => element.matches(':hover'))).toBe(true)
  expect(await background(), '停用按鈕滑鼠移上後的底色').toBe(beforeHover)
})
