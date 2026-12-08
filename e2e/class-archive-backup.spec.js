import { expect, test } from '@playwright/test'
import {
  captureBlobs, card, checkDownload, day, dialog, enter, exportButton, exportsOf, photo, readState,
  reminder, serverTime, service, settings, shownTime,
} from './class-backup-fixture.js'
import { pinHeader } from './pin-fixture.js'
import { active, archived, back, boot, button, intercept, signIn, storage, teacher } from './teacher-entry-fixture.js'
import { SENDER_LOCK_NAME } from '../src/revamp/sender/sender.js'

const oldExport = new Date(Date.parse(serverTime) - 8 * day).toISOString()
const archivedLabel = '已封存'
const archivedReason = '這個班已封存，不能再記'
const exact = (root, text) => root.getByText(text, { exact: true })
const more = target => target.getByRole('button', { name: /^更多：/ })
const operations = page => storage(page, 'queuedOps', 'getAll')
const confirmedRows = page => storage(page, 'confirmedRows', 'getAll')

async function start(page, context, fixture) {
  const model = service([{ ...fixture, rev: 8, class_seq: 8, last_export_at: oldExport }])
  model.extra = async ({ route, path, body }) => {
    if (!path.endsWith('/ops')) return false
    const [previous] = model.items
    const [op] = body.ops
    expect(op).toMatchObject({ type: 'class.set_status', expect: { rev: previous.rev } })
    const value = { status: op.payload.status }
    const next = { ...previous, value: { ...previous.value, ...value },
      rev: previous.rev + 1, class_seq: previous.class_seq + 1 }
    model.items = [next]
    await route.fulfill({ json: { class_seq: next.class_seq, server_time: model.time, receipts: [{
      op_id: op.op_id, status: 'committed', code: 'OK', class_seq: next.class_seq, committed_at: model.time,
      replayed: false, warnings: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
      changes: [{ entity: 'class', key: { class_id: next.class_id }, prev_rev: previous.rev, rev: next.rev, value }],
    }] } })
    return true
  }
  const calls = await model.add(context)
  await captureBlobs(page)
  await boot(page)
  await signIn(page)
  return { model, calls, key: [teacher.id, fixture.class_id] }
}

async function changeStatus(page, target, label) {
  await more(target).click()
  await page.getByRole('menuitem', { name: label, exact: true }).click()
}

async function returnToPicker(page) {
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  const menu = button(pinHeader(page), '更多功能')
  if (await menu.isVisible()) await menu.click()
  await back(page).click()
  await expect(page.getByRole('heading', { name: '選擇村莊', exact: true })).toBeVisible()
}

async function verifyExport(page, { model, calls, key }, name, reason, width) {
  await enter(page, name)
  await expect.poll(async () => (await readState(page, key)).readSyncedSeq).toBe(model.items[0].class_seq)
  await settings(page)
  const view = dialog(page)
  const general = view.getByRole('tabpanel', { name: '一般設定' })
  await expect(exact(general, reason)).toBeVisible()
  await expect(general.getByLabel('村莊名稱', { exact: true })).toBeDisabled()
  await expect(general.getByLabel('新任務類型', { exact: true })).toBeDisabled()
  await expect(button(view, '儲存設定')).toBeDisabled()
  await expect(exportButton(page)).toBeEnabled()
  const before = await readState(page, key)
  const rows = await confirmedRows(page)
  const queue = await operations(page)
  const downloads = []
  page.on('download', download => downloads.push(download))
  const callStart = calls.length
  const event = page.waitForEvent('download', { timeout: 5000 })
  await exportButton(page).click()
  await checkDownload(page, await event, 'ppt_backup_' + name + '_20261202.json', model.results[0])
  await expect(exact(general, shownTime)).toBeVisible()
  await expect(exact(general, reason)).toBeVisible()
  await expect(button(view, '儲存設定')).toBeDisabled()
  expect(downloads).toHaveLength(1)
  expect(exportsOf(calls).map(({ body }) => body)).toEqual([{ class_id: key[1] }])
  expect(calls.slice(callStart).filter(({ path }) => /\/(ops|read\/(state|changes))$/.test(path))).toEqual([])
  expect(await readState(page, key)).toEqual({ ...before, last_export_at: serverTime })
  expect(await confirmedRows(page)).toEqual(rows)
  expect(await operations(page)).toEqual(queue)
  if (width) await photo(page, '只能看仍可備份-' + width)
}

for (const width of [1180, 820, 390]) {
  test(width + ' 同卡保留更多與封存標籤，只有匯出更新備份提醒', async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 })
    const setup = await start(page, context, archived)
    const { model, key } = setup
    const name = archived.value.name
    const target = card(page, name)
    await expect(more(target)).toHaveAccessibleName('更多：取消封存')
    await expect(exact(target, archivedLabel)).toBeVisible()
    await expect(exact(target, reminder)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await photo(page, '封存卡與備份提醒-' + width)

    await changeStatus(page, target, '取消封存')
    await expect(more(target)).toHaveAccessibleName('更多：封存這個班')
    await expect(exact(target, archivedLabel)).toHaveCount(0)
    await expect(exact(target, reminder)).toBeVisible()
    expect((await readState(page, key)).last_export_at).toBe(oldExport)
    expect(model.items[0].last_export_at).toBe(oldExport)

    await changeStatus(page, target, '封存這個班')
    await expect(exact(target, archivedLabel)).toBeVisible()
    await expect(exact(target, reminder)).toBeVisible()
    expect((await readState(page, key)).last_export_at).toBe(oldExport)
    expect(model.items[0].last_export_at).toBe(oldExport)

    await verifyExport(page, setup, name, archivedReason, width)
    const listReads = model.classes
    await returnToPicker(page)
    await expect.poll(() => model.classes).toBeGreaterThan(listReads)
    await expect(more(target)).toHaveAccessibleName('更多：取消封存')
    await expect(exact(target, archivedLabel)).toBeVisible()
    await expect(exact(target, reminder)).toHaveCount(0)
    await photo(page, '已備份封存卡-' + width)
  })
}

for (const [fixture, label, next, reason] of [
  [{ ...active, value: { ...active.value, alias: '' } }, '封存這個班', 'archived', '正在封存，暫時不能再記'],
  [archived, '取消封存', 'active', archivedReason],
]) {
  test(label + '原操作仍待送時，同一個設定視窗可備份', async ({ page, context }) => {
    await page.addInitScript(name => {
      void navigator.locks.request(name, () => new Promise(() => {}))
    }, SENDER_LOCK_NAME)
    const setup = await start(page, context, fixture)
    const { name } = fixture.value
    const target = card(page, name)
    await changeStatus(page, target, label)
    await expect(exact(target, label === '取消封存' ? '取消封存待送' : '封存待送')).toBeVisible()
    await expect(exact(target, reminder)).toBeVisible()
    expect(await operations(page)).toMatchObject([{ status: 'queued', payload: { status: next } }])
    await verifyExport(page, setup, name, reason)
    expect(setup.calls.filter(({ path }) => path.endsWith('/ops'))).toEqual([])
  })
}

test('示範封存後同卡保留備份提醒，進班下載一份且後端零請求', async ({ page, context }) => {
  const calls = await intercept(context)
  await captureBlobs(page)
  await boot(page, '?demo=1')
  await back(page).click()
  const target = card(page, '測試班')
  await changeStatus(page, target, '封存這個班')
  await expect(more(target)).toHaveAccessibleName('更多：取消封存')
  await expect(exact(target, archivedLabel)).toBeVisible()
  await expect(exact(target, reminder)).toBeVisible()
  await enter(page, '測試班')
  await settings(page)
  await expect(exact(dialog(page), archivedReason)).toBeVisible()
  await expect(exportButton(page)).toBeEnabled()
  const downloads = []
  page.on('download', download => downloads.push(download))
  const event = page.waitForEvent('download', { timeout: 5000 })
  await exportButton(page).click()
  const download = await event
  const backup = await page.evaluate(async url => JSON.parse(await window.backupBlobs.get(url).text()), download.url())
  expect(backup).toMatchObject({ export_v: 1, rows: expect.arrayContaining([
    expect.objectContaining({ entity: 'class', value: expect.objectContaining({ status: 'archived' }) }),
  ]) })
  await checkDownload(page, download, 'ppt_backup_測試班_20261202.json', backup)
  await expect(dialog(page).getByText(/^上次匯出 /)).toBeVisible()
  expect(downloads).toHaveLength(1)
  await returnToPicker(page)
  await expect(exact(target, archivedLabel)).toBeVisible()
  await expect(exact(target, reminder)).toHaveCount(0)
  expect(calls).toEqual([])
})
