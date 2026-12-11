import { expect, test } from '@playwright/test'
import { controlHitArea } from './appearance-hit-area.js'
import { shownDate } from './date-field-fixture.js'
import process from 'node:process'
import { join } from 'node:path'
import { DEFAULT_SUBJECTS, DEFAULT_TASK_TYPES, nextDay } from '../src/revamp/today/today-model.js'

// 今日任務的「發布新任務」與就地展開的表單：鈕的外觀、三種按法展開、五個欄位與提示、預設值、「發布」停用、
// 「取消」收起與焦點、展開與收起時第三欄不動；全程不產生待送。表單展開時欄位結構與欄內捲動照舊成立。
const READY = '.ppt-app[data-app-status="ready"]'
const COL = '.ppt-work-page > [data-ppt-work-col="2"]'
const CARD = '.ppt-today-card'
const PUBLISH = '.ppt-today__publish'
const FORM = '.ppt-today-form'
const PRESSES = ['滑鼠', 'Enter', '空白鍵']
const NAME_HINT = '寫座號，不寫姓名或綽號'

test('發布新任務不用三句說明字即可填寫，三個欄位沒有說明關聯', async ({ page }) => {
  await openWorkPage(page)
  await page.locator(PUBLISH).click()
  const form = page.locator(FORM)
  await expect(form.getByText(NAME_HINT, { exact: true })).toHaveCount(0, { timeout: 2000 })
  await expect(form.getByText('今日發布，可調整截止日期', { exact: true })).toHaveCount(0)
  await expect(form.locator('input[aria-describedby]')).toHaveCount(0)
  await expect(form.getByLabel('截止日', { exact: true })).toBeEditable()
  await form.getByLabel('任務名稱', { exact: true }).fill('數學習作')
  await form.getByLabel('頁碼', { exact: true }).fill('p.12')
  await expect(form.getByRole('button', { name: '發布', exact: true })).toBeEnabled()
  const directory = process.env.PPT_KFB_SHOTS
  if (directory) await page.screenshot({ path: join(directory, 'KFB-06-發布新任務.png'), animations: 'disabled' })
})

async function openWorkPage(page, { width = 1180, height = 820 } = {}) {
  await page.setViewportSize({ width, height })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto('./')
  await page.locator(READY).waitFor({ state: 'attached' })
  await page.waitForFunction(() => Boolean(window.__pptTest?.demoClass && window.__pptTest?.today && window.__pptTest?.workPage && window.__pptTest?.plaza))
  await page.evaluate(() => window.__pptTest.demoClass.enter())
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  await expect(page.locator('.ppt-plaza-card').first()).toBeVisible()
  await expect(page.locator(PUBLISH)).toBeEnabled()
  await page.mouse.move(0, 0)
  return pageErrors
}

async function press(page, locator, how) {
  if (how === '滑鼠') return locator.click()
  await locator.focus()
  return page.keyboard.press(how === 'Enter' ? 'Enter' : 'Space')
}

const rectOf = (page, selector) => page.locator(selector).first().evaluate(element => element.getBoundingClientRect().toJSON())

function resolveVars(page, pairs) {
  return page.evaluate(entries => {
    const probe = document.createElement('div')
    document.body.append(probe)
    const out = {}
    for (const [property, value] of entries) {
      probe.style.cssText = `border-style: solid; border-width: 1px; ${property}: ${value}`
      out[`${property}|${value}`] = getComputedStyle(probe).getPropertyValue(property)
    }
    probe.remove()
    return out
  }, pairs)
}

async function expectStyle(page, selector, want, label) {
  const resolved = await resolveVars(page, Object.entries(want).filter(([, value]) => value.includes('var(')))
  const actual = await page.locator(selector).first().evaluate((element, names) => {
    const style = getComputedStyle(element)
    return Object.fromEntries(names.map(name => [name, style.getPropertyValue(name)]))
  }, Object.keys(want))
  for (const [property, value] of Object.entries(want)) {
    expect(actual[property], `${label} 的 ${property}`).toBe(value.includes('var(') ? resolved[`${property}|${value}`] : value)
  }
}

// 欄框裡面的寬度（扣掉框線與內距）。
const columnInner = page => page.locator(COL).evaluate(element => {
  const rect = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  return { left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft), right: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight) }
})

// 表單現在的樣子：每一欄的標籤、輸入元件的種類與值、提示。
const formFields = page => page.locator(`${FORM} .ppt-today-form__field`).evaluateAll(fields => fields.map(field => {
  const control = field.querySelector('input, select')
  const group = field.getAttribute('role') === 'radiogroup'
  return {
    label: field.querySelector('.ppt-today-form__label').textContent,
    kind: control ? (control.tagName === 'SELECT' ? 'select' : control.type) : (group ? 'radiogroup' : null),
    value: control ? control.value : field.querySelector('[role=radio][aria-checked=true]')?.textContent ?? '',
    hint: field.querySelector('.ppt-today-form__hint')?.textContent ?? null,
    name: control ? control.labels[0]?.querySelector('.ppt-today-form__label').textContent : null,
    described: control?.getAttribute('aria-describedby') ? document.getElementById(control.getAttribute('aria-describedby'))?.textContent : null,
  }
}))

// 這台裝置的今天（YYYY-MM-DD，照本地日期）。
const deviceToday = page => page.evaluate(() => {
  const day = new Date()
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-')
})

for (const width of [1180, 1440, 390]) {
  test(`發布新任務與表單（寬度 ${width}）：鈕整欄寬、外觀照指定值；三種按法展開與收起；五個欄位與提示、預設值；「發布」停用；「取消」收起、焦點回到鈕、再展開回到預設值；第三欄不動；不產生待送`, async ({ page }) => {
    const pageErrors = await openWorkPage(page, { width, height: 900 })
    const sync = page.locator('.ppt-work-topbar [data-sync-kind]')
    const syncBefore = await sync.evaluateAll(markers => markers.map(marker => [marker.dataset.syncKind, marker.textContent]))
    const publish = page.locator(PUBLISH)

    // 基準 40 行、共用.css 118～122 行。
    const inner = await columnInner(page)
    const button = await rectOf(page, PUBLISH)
    expect(button.left).toBeCloseTo(inner.left, 1)
    expect(button.right).toBeLessThan(inner.right)
    const hit = await publish.evaluate(controlHitArea)
    expect(Math.min(hit.width, hit.height)).toBeGreaterThanOrEqual(44)
    await expect(publish).toHaveText('發布新任務')
    expect(await publish.locator('svg').evaluate(element => element.getBoundingClientRect().toJSON())).toMatchObject({ width: 18, height: 18 })
    await expectStyle(page, PUBLISH, {
      height: '40px', 'font-weight': '700', 'font-size': '15px', color: 'rgb(255, 255, 255)', 'border-top-color': 'var(--ppt-look-mint-deep)',
      'border-top-width': '1px', 'background-color': 'var(--ppt-look-mint-deep)', 'border-top-left-radius': '12px', 'box-shadow': 'var(--ppt-look-shadow-1)',
    }, '發布新任務')
    await expect(publish).toHaveAttribute('aria-expanded', 'false')

    // 三種按法展開與收起
    // 第三欄第一張村民卡在整頁上的位置（加上捲動量，按鈕被捲進視窗時也比得準）
    const firstVillager = () => page.locator('.ppt-plaza-card').first().evaluate(element => {
      const rect = element.getBoundingClientRect()
      return { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height }
    })
    const villagerBefore = await firstVillager()
    for (const how of PRESSES) {
      await press(page, publish, how)
      await expect(publish, `${how} 展開`).toHaveAttribute('aria-expanded', 'true')
      await expect(page.locator(FORM)).toHaveCount(1)
      if (width >= 1024) expect(await firstVillager(), `${how} 展開時第三欄第一張村民卡`).toEqual(villagerBefore)
      await press(page, publish, how)
      await expect(publish, `${how} 收起`).toHaveAttribute('aria-expanded', 'false')
      await expect(page.locator(FORM)).toHaveCount(0)
      expect(await firstVillager(), `${how} 收起後第三欄第一張村民卡`).toEqual(villagerBefore)
    }

    // 展開：表單在鈕正下方（間距 8）、只在第二欄；五個欄位依序，標籤在上、輸入框整欄寬
    await publish.click()
    const form = await rectOf(page, FORM)
    const buttonOpen = await rectOf(page, PUBLISH)
    expect(form.top - buttonOpen.bottom).toBeCloseTo(8 + 16, 1)
    expect(form.left).toBeCloseTo(inner.left, 1)
    expect(form.right).toBeCloseTo(inner.right, 1)
    await expect(publish).toHaveAttribute('aria-controls', await page.locator(FORM).getAttribute('id'))
    const today = await deviceToday(page)
    expect(await formFields(page)).toEqual([
      { label: '任務名稱', kind: 'text', value: '', hint: null, name: '任務名稱', described: null },
      { label: '任務類型', kind: 'select', value: '作業', hint: null, name: '任務類型', described: null },
      { label: '頁碼', kind: 'text', value: '', hint: null, name: '頁碼', described: null },
      { label: '截止日', kind: 'text', value: shownDate(nextDay(today)), hint: null, name: '截止日', described: null },
      { label: '科目（選填）', kind: 'radiogroup', value: '', hint: null, name: null, described: null },
    ])
    const subjects = page.getByRole('radiogroup', { name: '科目（選填）', exact: true })
    await expect(subjects.getByRole('radio')).toHaveText([...DEFAULT_SUBJECTS])
    await expect(subjects.getByRole('radio', { checked: false })).toHaveCount(5)
    await expect(subjects.locator('[title]')).toHaveCount(0)
    await expect(page.locator(`${FORM} select option`)).toHaveText([...DEFAULT_TASK_TYPES])
    await expect(page.locator(`${FORM} [placeholder]`)).toHaveCount(0)
    const formInner = await page.locator(FORM).evaluate(element => {
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return { left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft), right: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight) }
    })
    for (const control of await page.locator(`${FORM} input, ${FORM} select`).evaluateAll(list => list.map(element => element.getBoundingClientRect().toJSON()))) {
      expect(control.left).toBeCloseTo(formInner.left, 1)
      expect(control.right).toBeCloseTo(formInner.right, 1)
      expect(control.height).toBeGreaterThanOrEqual(44)
    }
    await expectStyle(page, FORM, {
      'padding-top': '8px', 'background-color': 'var(--ppt-card)', 'border-top-color': 'var(--ppt-v4-line)', 'border-top-width': '1px',
      'border-top-left-radius': 'var(--ppt-r-2)', 'box-shadow': 'var(--ppt-v4-sh-card)',
    }, '表單外框')
    await expectStyle(page, `${FORM} .ppt-today-form__label`, { 'font-size': '12px', 'font-weight': '700', color: 'var(--ppt-text)' }, '標籤')
    await expect(page.locator(`${FORM} .ppt-today-form__hint`)).toHaveCount(0)
    for (const selector of [`${FORM} input[type="text"]`, `${FORM} select`]) {
      await expectStyle(page, selector, {
        'min-height': '44px', 'border-top-width': '1px', 'border-top-color': 'var(--ppt-btn-line)', 'border-top-left-radius': 'var(--ppt-r-2)',
        'padding-left': '10px', 'padding-right': '10px', color: 'var(--ppt-text)',
      }, selector)
    }
    await expectStyle(page, `${FORM} [data-date-field] input`, {
      'min-height': '44px', 'border-top-width': '1px', 'border-top-color': 'var(--ppt-btn-line)', 'border-top-left-radius': 'var(--ppt-r-2)',
      'padding-left': '10px', 'padding-right': '38px', color: 'var(--ppt-text)',
    }, `${FORM} [data-date-field] input`)

    // 底部靠右「取消」「發布」，間距 6；空表單不能發布
    const cancel = page.locator(FORM).getByRole('button', { name: '取消', exact: true })
    const submit = page.locator(FORM).getByRole('button', { name: '發布', exact: true })
    await expect(submit).toBeDisabled()
    const [cancelBox, submitBox] = [await cancel.evaluate(element => element.getBoundingClientRect().toJSON()), await submit.evaluate(element => element.getBoundingClientRect().toJSON())]
    expect(submitBox.left - cancelBox.right).toBeCloseTo(6, 1)
    expect(submitBox.right).toBeCloseTo(formInner.right, 1)
    for (const rect of [cancelBox, submitBox]) expect(Math.min(rect.width, rect.height)).toBeGreaterThanOrEqual(44)
    await expectStyle(page, `${FORM} .ppt-today-btn--primary`, {
      'border-top-style': 'dashed', 'border-top-color': 'var(--ppt-button-disabled-edge)', 'background-color': 'var(--ppt-button-disabled-face)', color: 'var(--ppt-button-disabled-ink)', 'font-weight': '700',
    }, '停用的發布')
    await expectStyle(page, `${FORM} .ppt-today-btn:not(.ppt-today-btn--primary)`, {
      'border-top-color': 'var(--ppt-button-edge)', 'background-color': 'var(--ppt-card)', color: 'var(--ppt-button-ink)', 'box-shadow': '0 4px 0 var(--ppt-button-base)',
    }, '取消')
    await submit.click({ force: true })
    await page.keyboard.press('Enter')
    await expect(page.locator(CARD)).toHaveCount(0)
    expect(await page.evaluate(async () => (await window.__pptTest.studentMode.inspect()).queue)).toEqual([])

    // 另開乾淨的瀏覽器情境驗真提交，原頁繼續驗取消和零寫入。
    const submitting = await page.context().browser().newPage({ baseURL: page.url() })
    try {
      await openWorkPage(submitting, { width, height: 900 })
      await submitting.context().setOffline(true)
      await submitting.locator(PUBLISH).click()
      await submitting.getByLabel('任務名稱', { exact: true }).fill('測試習作')
      await submitting.getByLabel('截止日', { exact: true }).fill(await deviceToday(submitting))
      await submitting.locator(FORM).getByRole('button', { name: '發布', exact: true }).click()
      await expect(submitting.locator(CARD)).toContainText('測試習作')
      await expect(submitting.locator(FORM)).toHaveCount(0)
      const queue = await submitting.evaluate(async () => (await window.__pptTest.studentMode.inspect()).queue)
      expect(queue).toHaveLength(1)
      expect(queue[0]).toMatchObject({ type: 'task.create', payload: { title: '測試習作' } })
    } finally {
      await submitting.close()
    }

    // 預設值跟著資料：寫入另一組任務類型後第一項跟著變；一位改成在家自學後全班少一人
    await page.evaluate(() => window.__pptTest.today.setTaskTypes(['考試', '作業', '通知單']))
    await expect(page.locator(`${FORM} select option`)).toHaveText(['考試', '作業', '通知單'])
    await expect(page.locator(`${FORM} select`)).toHaveValue('考試')
    await page.evaluate(() => window.__pptTest.plaza.updateStudent(25, { enrollment_status: 'home_study' }))
    const exemptions = page.locator(FORM).getByRole('button', { name: '不用交 1 人', exact: true })
    await expect(exemptions).toHaveAttribute('aria-expanded', 'false')

    // 改過之後按「取消」：收起、焦點回到鈕；再展開時欄位是預設值
    await page.locator(`${FORM} select`).selectOption('通知單')
    await page.locator(`${FORM} input[type="text"]`).nth(1).fill('p.14')
    await page.locator(`${FORM} [data-date-field] input`).fill(today)
    await cancel.click()
    await expect(page.locator(FORM)).toHaveCount(0)
    await expect(publish).toBeFocused()
    await expect(publish).toHaveAttribute('aria-expanded', 'false')
    expect(await firstVillager(), '取消後第三欄第一張村民卡').toEqual(villagerBefore)
    await publish.click()
    expect((await formFields(page)).map(field => field.value)).toEqual(['', '考試', '', shownDate(nextDay(today)), ''])
    await expect(exemptions).toHaveAttribute('aria-expanded', 'false')
    await expect(subjects.getByRole('radio', { checked: false })).toHaveCount(5)

    expect(await sync.evaluateAll(markers => markers.map(marker => [marker.dataset.syncKind, marker.textContent])), '頁首同步指示不變（沒有產生待送）').toEqual(syncBefore)
    expect(pageErrors).toEqual([])
  })
}

for (const [width, height] of [[1180, 820], [1440, 900]]) {
  test(`表單展開時的欄位結構與欄內捲動（${width}×${height}）：表單接在發布新任務下面、不在捲動區裡；捲到欄固定後欄不超出視窗、清單捲得到最後一張`, async ({ page }) => {
    await openWorkPage(page, { width, height })
    await page.evaluate(() => window.__pptTest.workPage.seedTodayTasks(Array.from({ length: 12 }, () => ({}))))
    await expect(page.locator(CARD)).toHaveCount(12)
    await page.locator(PUBLISH).click()
    const children = await page.locator(COL).evaluate(column => [...column.children].map(child => ['ppt-today__title', 'ppt-today__publish', 'ppt-today-form', 'ppt-today__list'].find(name => child.classList.contains(name))))
    expect(children).toEqual(['ppt-today__title', 'ppt-today__publish', 'ppt-today-form', 'ppt-today__list'])
    const top = (await rectOf(page, COL)).y
    const column = await rectOf(page, COL)
    expect(column.bottom).toBeLessThanOrEqual(height)
    for (const selector of ['.ppt-today__title', PUBLISH, FORM]) {
      const rect = await rectOf(page, selector)
      expect(rect.y, selector).toBeGreaterThanOrEqual(0)
      expect(rect.bottom, selector).toBeLessThanOrEqual(height)
    }
    const list = await page.locator('.ppt-today__list').evaluate(area => {
      area.scrollTop = area.scrollHeight
      return { overflowY: getComputedStyle(area).overflowY, top: area.scrollTop, max: area.scrollHeight - area.clientHeight, bottom: area.getBoundingClientRect().bottom }
    })
    expect(list.overflowY).toBe('auto')
    expect(list.max).toBeGreaterThan(0)
    expect(list.top).toBe(list.max)
    expect((await rectOf(page, COL)).y).toBe(top)
    const last = await page.locator(CARD).last().evaluate(card => card.getBoundingClientRect().bottom)
    expect(last).toBeLessThanOrEqual(list.bottom)
    expect(last).toBeLessThanOrEqual(column.bottom)
  })
}
