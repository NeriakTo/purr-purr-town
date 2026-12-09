import process from 'node:process'
import { expect, test } from '@playwright/test'
import { DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { button, enterSettingsClass, openSettings, otherScope, schoolKey, settings } from './school-comment-class-fixture.js'

const grade = root => root.getByLabel('年級', { exact: true })
const classNum = root => root.getByLabel('班序', { exact: true })
const save = root => button(root, '儲存設定')
const gradeError = '年級須為 1 到 6 的整數'
const classError = '班序須為 1 到 30 的整數'

async function screenshot(page, name) {
  if (process.env.PPT_ASSESSMENT_SHOT_DIR) {
    await page.screenshot({ path: process.env.PPT_ASSESSMENT_SHOT_DIR + '/' + name + '.png', animations: 'disabled' })
  }
}

for (const width of [1180, 390]) {
  test(width + ' 村莊基本資訊只新增兩個標籤，兩欄可操作、無水平溢出、單鍵存檔後重開取回', async ({ page }) => {
    const requests = await enterSettingsClass(page, width)
    const root = await openSettings(page)
    const section = root.locator('section').filter({ has: page.getByRole('heading', { name: '村莊基本資訊' }) })
    await expect(section.locator('label')).toHaveText(['村莊名稱', '村莊別名（選填）', '學年度', '年級', '班序', '村長姓名'])
    const maintenance = section.locator('.ppt-settings__maintenance')
    await expect(maintenance).toHaveCount(1)
    await expect(maintenance).toHaveText('維護用代碼顯示')
    await button(maintenance, '顯示').click()
    await expect(maintenance.locator('code')).toHaveText(DEMO_SCOPE.classId)
    await button(maintenance, '收起').click()
    await expect(root.getByText(gradeError, { exact: true })).toHaveCount(0)
    await expect(root.getByText(classError, { exact: true })).toHaveCount(0)
    for (const field of [grade(root), classNum(root)]) {
      await expect(field).toHaveValue('')
      await expect(field).not.toHaveAttribute('placeholder')
      const box = await field.boundingBox()
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
    }
    const overflow = await section.evaluate(node => {
      const containers = [node, document.documentElement]
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.matches('[role="dialog"]') || parent.scrollHeight > parent.clientHeight) containers.push(parent)
      }
      return Math.max(...containers.map(item => item.scrollWidth - item.clientWidth))
    })
    expect(overflow).toBe(0)
    await grade(root).fill('6')
    await classNum(root).fill('30')
    await classNum(root).scrollIntoViewIfNeeded()
    await screenshot(page, width + '-村莊基本資訊')
    await save(root).click()
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0]).toMatchObject({
      classId: DEMO_SCOPE.classId, type: 'setting.set', expect: { rev: 0 }, payload: { key: schoolKey, value: { grade: 6, classNum: 30 } },
    })
    await expect(root.getByText('待送', { exact: true })).toHaveCount(0)
    await button(root, '取消').click()
    const reopened = await openSettings(page)
    await expect(grade(reopened)).toHaveValue('6')
    await expect(classNum(reopened)).toHaveValue('30')
  })
}

test('1180 只在填錯時顯示核定字句，舊班可儲存其他設定，切班獨立與未建班停用', async ({ page }) => {
  const requests = await enterSettingsClass(page, 1180)
  const root = await openSettings(page)
  await root.getByLabel('村莊名稱').fill('測試甲班')
  await save(root).click()
  await expect.poll(() => requests.length).toBe(1)
  expect(requests.map(op => op.type)).toEqual(['class.update_info'])
  await grade(root).fill('7')
  await save(root).click()
  await expect(root.getByText(gradeError, { exact: true })).toBeVisible()
  expect(requests).toHaveLength(1)
  await grade(root).fill('1')
  await classNum(root).fill('31')
  await save(root).click()
  await expect(root.getByText(classError, { exact: true })).toBeVisible()
  await expect(root.getByText(gradeError, { exact: true })).toHaveCount(0)
  await screenshot(page, '1180-錯誤字句')
  expect(requests).toHaveLength(1)
  await classNum(root).fill('')
  await save(root).click()
  await expect.poll(() => requests.length).toBe(2)
  expect(requests[1].payload).toEqual({ key: schoolKey, value: { grade: 1, classNum: null } })
  await page.evaluate(scope => window.__pptTest.board.enterScope(scope), otherScope)
  await expect(settings(page)).toHaveCount(0)
  const other = await openSettings(page)
  await expect(grade(other)).toHaveValue('6')
  await expect(classNum(other)).toHaveValue('30')
  await grade(other).fill('')
  await classNum(other).fill('')
  await save(other).click()
  await expect.poll(() => requests.length).toBe(3)
  expect(requests[2]).toMatchObject({ classId: otherScope.classId, expect: { rev: 1 },
    payload: { key: schoolKey, value: { grade: null, classNum: null } } })
  await page.evaluate(async scope => {
    window.__pptTest.board.enterScope(scope)
    await window.__pptTest.studentMode.setClassState({ notCreated: true })
  }, DEMO_SCOPE)
  await expect(settings(page)).toHaveCount(0)
  const returned = await openSettings(page)
  await expect(grade(returned)).toHaveValue('1')
  await expect(classNum(returned)).toHaveValue('')
  await expect(save(returned)).toBeDisabled()
  await expect(grade(returned)).toBeDisabled()
  await expect(classNum(returned)).toBeDisabled()
})
