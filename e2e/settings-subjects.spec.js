import { expect, test } from '@playwright/test'
import { openCard, passport, tab } from './passport-fixture.js'
import { revealWorkFunctions } from './work-menu-fixture.js'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const defaults = ['國語', '數學', '英語', '社會', '自然']

test('一般設定可新增和刪除科目，首存用零版次並更新開著的發布表單', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass))
  await page.evaluate(async () => {
    const { demoClass, plaza, shell } = window.__pptTest
    await demoClass.enter()
    await plaza.updateStudent(7, { exempt_subjects: ['自然'] })
    shell.navigate('work')
  })
  const publish = button(page, '發布新任務')
  await publish.click()
  const form = page.locator('.ppt-today-form')
  const radios = form.getByRole('radio')
  await expect(radios).toHaveText(defaults)
  await form.getByRole('radio', { name: '自然', exact: true }).click()

  await revealWorkFunctions(page)
  await button(page, '村莊設定').first().click()
  const settings = page.getByRole('dialog', { name: '村莊設定', exact: true })
  const section = settings.locator('.ppt-settings__subjects')
  const input = section.getByRole('textbox', { name: '新科目', exact: true })
  const chips = section.locator('.ppt-settings__chip > span')
  const add = button(section, '新增')
  const remove = name => button(section, '刪除科目：' + name)
  await expect(section.getByRole('heading')).toHaveText('科目')
  await expect(section).not.toHaveAttribute('data-history-destination')
  await expect(section.getByText(/^小野修改前/)).toHaveCount(0)
  await expect(chips).toHaveText(defaults)
  await expect(input).toHaveAttribute('maxlength', '50')
  await input.fill('合成' + '科'.repeat(49))
  await expect(input).toHaveValue('合成' + '科'.repeat(48))
  await input.fill(' 國語 ')
  await add.click()
  await expect(section.getByRole('alert')).toHaveText('科目不能重複')
  await input.fill('  合成科目  ')
  await add.click()
  await expect(chips).toHaveText([...defaults, '合成科目'])

  await remove('自然').click()
  const confirmation = page.getByRole('alertdialog', { name: '刪除科目「自然」？', exact: true })
  await expect(confirmation.locator('p')).toHaveText('已發布的作業不受影響')
  await button(confirmation, '取消').click()
  await expect(remove('自然')).toBeFocused()
  await remove('自然').click()
  await button(confirmation, '刪除').click()
  await expect(input).toBeFocused()
  for (const name of ['數學', '英語', '社會', '合成科目']) {
    await remove(name).click()
    await button(page.getByRole('alertdialog', { name: '刪除科目「' + name + '」？', exact: true }), '刪除').click()
  }
  await remove('國語').click()
  await expect(section.getByRole('alert')).toHaveText('至少保留一個科目')
  await input.fill('合成科目')
  await add.click()
  await button(settings, '儲存設定').click()
  const { queue } = await page.evaluate(() => window.__pptTest.studentMode.inspect())
  expect(queue.map(({ type, payload, expect: version }) => ({ type, payload, expect: version }))).toEqual([{
    type: 'setting.set', payload: { key: 'subjects', value: ['國語', '合成科目'] }, expect: { rev: 0 },
  }])
  if (await settings.isVisible()) await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await expect(radios).toHaveText(['國語', '合成科目'])
  await expect(form.getByRole('radio', { checked: true })).toHaveCount(0)
  await openCard(page, 7)
  await tab(page, '編輯資料').click()
  await expect(passport(page).locator('[data-exempt-subject]')).toHaveText(['國語', '合成科目', '自然'])
  await expect(button(passport(page), '自然')).toHaveAttribute('aria-pressed', 'true')
})
