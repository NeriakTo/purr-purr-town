import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { active, archived, button, cardButton, denied, intercept, photo, storage, teacher } from './teacher-entry-fixture.js'
import { pinHeader } from './pin-fixture.js'

export const day = 86_400_000
export const serverTime = '2026-12-02T18:45:33.000Z'
export const shownTime = '上次匯出 2026/12/03 02:45'
export const reminder = '逾 7 天未備份'
export const original = {
  ...active, value: { ...active.value, alias: '測試01 /\\:*?"<>| 測試02' },
}
export const name = original.value.alias
export const address = [teacher.id, original.class_id]
export const dialog = page => page.getByRole('dialog', { name: '村莊設定', exact: true })
export const exportButton = page => button(dialog(page), '匯出備份檔')
export const card = (page, name) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
export const readState = (page, key = address) => storage(page, 'classState', 'get', key)
export const exportsOf = requests => requests.filter(({ path }) => path.endsWith('/read/export'))
export const release = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

const classRow = item => ({ entity: 'class', rev: item.rev, key: { class_id: item.class_id }, value: item.value })
export function snapshot(item, exported_at) {
  const class_id = item.class_id
  return {
    server_time: exported_at, export_v: 1, exported_at, class_id, class_seq: item.class_seq,
    rows: [classRow(item), { entity: 'student', key: { student_id: 'test-student-01' }, rev: 1,
      value: { name: '測試03', enrollment_status: 'enrolled', seat_number: 1 } }],
    transactions: [{ transaction_id: 'test-transaction-01', student_id: 'test-student-01',
      occurred_at: exported_at, class_seq: 1, delta: 10 }],
    effects: [{ class_id, effect_id: 'test-effect-01' }],
    rule_versions: [{ class_id, rule_id: 'test-rule-01', rev: 1 }],
  }
}

export function service(items = [original, archived]) {
  const model = { time: serverTime, items, export: null, extra: null, omitTime: false, results: [], classes: 0 }
  model.record = classId => {
    const item = model.items.find(row => row.class_id === classId)
    expect(item).toBeDefined()
    if (item.last_export_at === null || Date.parse(item.last_export_at) < Date.parse(model.time)) {
      model.items = model.items.map(row => row === item ? { ...row, last_export_at: model.time } : row)
    }
    const backup = snapshot(item, model.time)
    model.results.push(backup)
    return backup
  }
  model.add = context => intercept(context, async args => {
    const { route, path, body } = args
    if (await model.extra?.(args)) return true
    if (path.endsWith('/read/classes')) {
      model.classes++
      await route.fulfill({ json: { classes: model.items, ...(!model.omitTime && { server_time: model.time }) } })
    } else if (path.endsWith('/read/export')) {
      if (model.export) await model.export(args)
      else await route.fulfill({ json: model.record(body.class_id) })
    } else if (/\/read\/(state|changes)$/.test(path)) {
      const item = model.items.find(row => row.class_id === body.class_id)
      if (!item) {
        await denied(route, 403, 'CLASS_FORBIDDEN')
        return true
      }
      const full = path.endsWith('/state')
      await route.fulfill({ json: {
        class_seq: item.class_seq, rows: [classRow(item)], legacy_effects: [], payroll: [], agent_batches: [],
        ...(full ? { transactions: { items: [], next: null }, operations: { items: [], next: null } }
          : { full: false, transactions: [], operations: [] }),
      } })
    } else return false
    return true
  })
  return model
}

export async function enter(page, classroom = name) {
  await cardButton(page, classroom).click()
  const town = button(page.locator('.ppt-map-topbar'), '進入小鎮')
  await expect(town.or(pinHeader(page))).toBeVisible()
  if (await town.isVisible()) await town.click()
}

export async function settings(page) {
  const menu = button(pinHeader(page), '更多功能')
  if (await menu.isVisible()) await menu.click()
  const entry = button(pinHeader(page), '村莊設定')
  await entry.click()
  await expect(dialog(page)).toBeVisible()
  return await menu.isVisible() ? menu : entry
}

export async function setOnline(page, online) {
  await page.evaluate(online => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: online })
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  }, online)
}

export async function captureBlobs(page) {
  await page.addInitScript(() => {
    const create = URL.createObjectURL
    window.backupBlobs = new Map()
    URL.createObjectURL = function (blob) {
      const url = create.call(this, blob)
      if (blob.type === 'application/json') window.backupBlobs.set(url, blob)
      return url
    }
  })
}

export async function evidence(name, details) {
  if (process.env.PPT_TEACHER_ENTRY_SHOTS) {
    await writeFile(join(process.env.PPT_TEACHER_ENTRY_SHOTS, name + '.json'), JSON.stringify(details, null, 2) + '\n')
  }
}

export async function checkDownload(page, download, filename, expected) {
  expect(download.suggestedFilename()).toBe(filename)
  const blob = await page.evaluate(async url => {
    const blob = window.backupBlobs.get(url)
    return blob && { type: blob.type, value: JSON.parse(await blob.text()) }
  }, download.url())
  expect(blob).toEqual({ type: 'application/json', value: expected })
  const failure = await download.failure()
  if (failure === 'canceled' && process.env.PPT_WEALTH_BLOB_PROOF === '1') {
    console.log('DOWNLOAD-DISK-UNVERIFIED: ' + filename)
  } else {
    expect(failure).toBeNull()
    expect(JSON.parse(await readFile(await download.path(), 'utf8'))).toEqual(expected)
  }
  const title = test.info().title.replace(/[\\/:*?"<>|]/g, '_')
  const stamp = expected.exported_at.replaceAll(':', '')
  await evidence('下載證據-' + title + '-' + stamp, { filename, failure, blob })
}

export { photo }
