import { Buffer } from 'node:buffer'
import ExcelJS from 'exceljs'
import { expect, test } from '@playwright/test'
import { button, commentRow, enter, expand, inspect, open, shot } from './comments-fixture.js'
import { schoolSetting } from './comment-school-fixture.js'
import { DEMO_ROWS, DEMO_SCOPE, studentIdOf } from '../src/revamp/testing/demo/demo-class.js'

test.use({ reducedMotion: 'reduce', timezoneId: 'Asia/Taipei' })

const term = root => root.getByRole('combobox', { name: '學期', exact: true })
const search = root => root.getByRole('searchbox', { name: '搜尋姓名或座號' })
const comment = root => root.getByLabel('評語', { exact: true })
const motto = root => root.getByLabel('八字箴言', { exact: true })
const undo = root => button(root, '復原')
const redo = root => button(root, '重做')
const copy = root => button(root, '複製')
const key = commentRow(1, {}).key
const saves = api => api.requests.filter(op => op.type === 'comment.save')
const requests = api => api.requests.filter(op => op.type === 'comment.request_generation')
const names = root => root.locator('.ppt-comments__name')
const completed = root => root.locator('.ppt-comments__stats').first().locator('span')
const queueCount = async (page, count) => expect.poll(async () => (await inspect(page)).queue.length).toBe(count)
const close = root => button(root, '關閉').click()

async function edit(root, value) {
  await comment(root).fill(value)
  await comment(root).press('Tab')
}

async function move(root, control, value) {
  await control(root).click()
  await expect(comment(root)).toHaveValue(value)
}

async function blockStorage(page) {
  await page.evaluate(() => {
    window.__commentBlocked = true
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'queuedOps' && value.type === 'comment.save' && window.__commentBlocked) {
        throw new DOMException('測試失敗', 'QuotaExceededError')
      }
      return add.call(this, value, key)
    }
  })
}

const unblock = page => page.evaluate(() => { window.__commentBlocked = false })

async function fakeClipboard(page) {
  await page.evaluate(() => {
    window.__copiedComments = []
    window.__clipboardMode = 'ok'
    const substitute = { writeText: async text => {
      if (window.__clipboardMode === 'denied') throw new DOMException('測試拒權', 'NotAllowedError')
      window.__copiedComments.push(text)
    } }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, get: () => window.__clipboardMode === 'missing' ? undefined : substitute,
    })
  })
}

const clipboardMode = (page, mode) => page.evaluate(mode => { window.__clipboardMode = mode }, mode)
const copied = page => page.evaluate(() => window.__copiedComments)

async function settleGeneration(page, api, number, fields, options) {
  await expect.poll(() => requests(api).length).toBe(number)
  api.finish(requests(api)[number - 1], fields, options)
  await page.clock.runFor(5200)
}

test('評語歷史第 15、16 次入列，兩端各 14 步，同字保留分支，清空與多行只寫正文', async ({ page }) => {
  test.setTimeout(90_000)
  await enter(page, { comments: [commentRow(1, { comment: '測試基線', observation: '測試觀察', motto: '測試箴言' })] })
  const root = await open(page)
  await expand(root)
  await expect(undo(root)).toBeDisabled()
  let writes = 0
  for (let i = 1; i <= 16; i++) {
    await edit(root, '測試評語' + i)
    await queueCount(page, ++writes)
    if (i < 15) continue
    for (let j = i - 1; j >= i - 14; j--) await move(root, undo, '測試評語' + j)
    await expect(undo(root)).toBeDisabled()
    await queueCount(page, writes += 14)
    for (let j = i - 13; j <= i; j++) await move(root, redo, '測試評語' + j)
    await expect(redo(root)).toBeDisabled()
    await queueCount(page, writes += 14)
    await redo(root).evaluate(node => node.click())
    await queueCount(page, writes)
  }
  await move(root, undo, '測試評語15')
  await edit(root, '測試評語15')
  await queueCount(page, ++writes)
  await expect(redo(root)).toBeEnabled()
  await edit(root, ' 測試第一行\n測試第二行 ')
  await queueCount(page, ++writes)
  await expect(redo(root)).toBeDisabled()
  await edit(root, '')
  await queueCount(page, ++writes)
  await move(root, undo, ' 測試第一行\n測試第二行 ')
  await queueCount(page, ++writes)
  await expect(root.getByLabel('觀察紀錄')).toHaveValue('測試觀察')
  await expect(motto(root)).toHaveValue('測試箴言')
  const { queue } = await inspect(page)
  expect(queue.every((op, i) => op.type === 'comment.save' && op.payload.student_id === key.student_id &&
    op.payload.semester === key.semester && Object.keys(op.payload).sort().join() === 'comment,semester,student_id' &&
    (i === 0 ? op.expect.rev === 1 : op.expect.after_op === queue[i - 1].op_id))).toBe(true)
})

test('雙向歷史遇評語鎖停用，解鎖保留位置，箴言鎖與學生、學期、頁籤各自獨立', async ({ page }) => {
  await enter(page, { comments: [commentRow(1, { motto: '測試箴言', motto_locked: true }), commentRow(1, {}, '114-1')] })
  const root = await open(page)
  await expand(root)
  await edit(root, '測試甲')
  await queueCount(page, 1)
  await edit(root, '測試乙')
  await queueCount(page, 2)
  await move(root, undo, '測試甲')
  await button(root, '鎖定評語').click()
  await expect(comment(root)).toBeDisabled()
  await expect(undo(root)).toBeDisabled()
  await expect(redo(root)).toBeDisabled()
  for (const control of [undo(root), redo(root)]) await control.evaluate(node => node.click())
  await comment(root).dispatchEvent('paste')
  await queueCount(page, 4)
  await expect(comment(root)).toHaveValue('測試甲')
  await button(root, '解除鎖定評語').click()
  await expect(undo(root)).toBeEnabled()
  await expect(redo(root)).toBeEnabled()
  await expect(motto(root)).toBeDisabled()
  await root.getByRole('tab', { name: '行為' }).click()
  await expect(undo(root)).toHaveCount(0)
  await root.getByRole('tab', { name: '評語' }).click()
  await expect(redo(root)).toBeEnabled()
  await expand(root, '測試02')
  await expect(undo(root)).toBeDisabled()
  await expect(redo(root)).toBeDisabled()
  await expand(root)
  await expect(redo(root)).toBeEnabled()
  await term(root).selectOption('114-1')
  await expand(root)
  await expect(undo(root)).toBeDisabled()
  await edit(root, '測試前學期')
  await queueCount(page, 6)
  await term(root).selectOption('114-2')
  await expand(root)
  await move(root, redo, '測試乙')
  await term(root).selectOption('114-1')
  await expand(root)
  await move(root, undo, '')
  await queueCount(page, 8)
})

test('原生復原留在草稿，離焦與快速連按不重送，重開與重整只讀回正文', async ({ page }) => {
  await enter(page, { comments: [commentRow(1, { comment: '測試基線' })] })
  let root = await open(page)
  await expand(root)
  await expect(undo(root)).toBeDisabled()
  await comment(root).focus()
  await comment(root).evaluate(node => node.setSelectionRange(node.value.length, node.value.length))
  await comment(root).press('x')
  await queueCount(page, 0)
  await comment(root).press('ControlOrMeta+z')
  await expect(comment(root)).toHaveValue('測試基線')
  await comment(root).press('Tab')
  await queueCount(page, 0)
  await comment(root).focus()
  await comment(root).evaluate(node => node.setSelectionRange(node.value.length, node.value.length))
  await comment(root).press('x')
  await comment(root).press('Home')
  await comment(root).press('y')
  await comment(root).press('ControlOrMeta+z')
  await expect(comment(root)).toHaveValue('測試基線x')
  await queueCount(page, 0)
  await comment(root).press('Tab')
  await queueCount(page, 1)
  await move(root, undo, '測試基線')
  await queueCount(page, 2)
  await edit(root, '測試第一份')
  await queueCount(page, 3)
  await comment(root).fill('測試與離焦競合')
  await move(root, undo, '測試第一份')
  await queueCount(page, 5)
  await move(root, redo, '測試與離焦競合')
  await queueCount(page, 6)
  await undo(root).evaluate(node => { node.click(); node.click(); node.click() })
  await expect(comment(root)).toHaveValue('測試基線')
  await expect(undo(root)).toBeDisabled()
  await queueCount(page, 8)
  const { queue } = await inspect(page)
  expect(queue.map(op => op.payload)).toEqual(
    ['測試基線x', '測試基線', '測試第一份', '測試與離焦競合', '測試第一份', '測試與離焦競合', '測試第一份', '測試基線']
      .map(comment => ({ ...key, comment })))
  await comment(root).fill('測試關窗草稿')
  await close(root)
  await expect(root).toHaveCount(0)
  await queueCount(page, 9)
  root = await open(page)
  await expand(root)
  await expect(comment(root)).toHaveValue('測試關窗草稿')
  await expect(undo(root)).toBeDisabled()
  await edit(root, '測試重整前')
  await queueCount(page, 10)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__pptTest?.shell))
  await button(page, '進入村莊').click()
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  await page.evaluate(() => window.__pptTest.shell.navigate('work'))
  root = await open(page)
  await expand(root)
  await expect(comment(root)).toHaveValue('測試重整前')
  await expect(undo(root)).toBeDisabled()
  await expect(redo(root)).toBeDisabled()
})

test('切班與換帳號關閉舊視窗，相同學生學期也不繼承歷史和搜尋', async ({ page }) => {
  const base = commentRow(1, { comment: '測試共用樣本' })
  await enter(page, { comments: [base] })
  const root = await open(page)
  await search(root).fill('測試01')
  await expand(root)
  await edit(root, '測試原班草稿')
  await expect(undo(root)).toBeEnabled()
  const classId = '00000000-0000-4000-8000-00000000c099'
  const accountId = '00000000-0000-4000-8000-00000000a002'
  const otherClass = { ...DEMO_SCOPE, classId }
  const switchedAccount = { ...otherClass, accountId }
  const rows = [...DEMO_ROWS.map(row => row.entity === 'class' ? { ...row, key: { class_id: classId } } : row),
    base, { entity: 'setting', key: { key: 'currentSemester' }, rev: 1, value: { value: key.semester } }]
  await page.evaluate(async ({ scope, rows }) => {
    await window.__pptTest.board.loadConfirmed({ scope, rows, class_seq: 2 })
    window.__pptTest.board.enterScope(scope)
  }, { scope: otherClass, rows })
  await expect(root).toHaveCount(0)
  await open(page)
  await expect(search(root)).toHaveValue('')
  await expand(root)
  await expect(comment(root)).toHaveValue('測試共用樣本')
  await expect(undo(root)).toBeDisabled()
  await edit(root, '測試他班草稿')
  await expect(undo(root)).toBeEnabled()
  await page.evaluate(async ({ scope, rows }) => {
    await window.__pptTest.v33.changeAccount()
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('ppt-revamp')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('accountSettings', 'readwrite')
        tx.objectStore('accountSettings').put({ status: 'unset' }, [scope.accountId, 'teacherPin'])
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onabort = () => { db.close(); reject(tx.error) }
      }
    })
    await window.__pptTest.board.loadConfirmed({ scope, rows, class_seq: 2 })
    window.__pptTest.board.enterScope(scope)
  }, { scope: switchedAccount, rows })
  await expect(root).toHaveCount(0)
  await open(page)
  await expand(root)
  await expect(comment(root)).toHaveValue('測試共用樣本')
  await expect(undo(root)).toBeDisabled()
})

test('歷史本機失敗可重試，離線鏈在重連成功結算，拒收回退並沿既有衝突子窗', async ({ page }) => {
  const api = await enter(page, { connected: true, comments: [commentRow(1, { comment: '測試基線' })] })
  let root = await open(page)
  await expand(root)
  await expect(undo(root)).toBeDisabled()
  api.offline(true)
  await page.context().setOffline(true)
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await edit(root, '測試離線寫入')
  await queueCount(page, 1)
  await blockStorage(page)
  await undo(root).click()
  await expect(root.getByText('沒有存進這台裝置')).toBeVisible()
  await expect(comment(root)).toHaveValue('測試離線寫入')
  await queueCount(page, 1)
  await unblock(page)
  await move(root, undo, '測試基線')
  await queueCount(page, 2)
  const offline = (await inspect(page)).queue
  expect(offline[1]).toMatchObject({ type: 'comment.save', expect: { after_op: offline[0].op_id }, payload: { ...key, comment: '測試基線' } })
  await close(root)
  await expect(root).toHaveCount(0)
  root = await open(page)
  await expand(root)
  await expect(comment(root)).toHaveValue('測試基線')
  await expect(redo(root)).toBeDisabled()
  api.offline(false)
  await page.context().setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.clock.runFor(6000)
  await queueCount(page, 0)
  expect(saves(api).map(op => op.op_id)).toEqual(offline.map(op => op.op_id))
  await edit(root, '測試已確認')
  await expect.poll(() => saves(api).length).toBe(3)
  await queueCount(page, 0)
  api.reject('STALE_STATE')
  await undo(root).click()
  await expect(button(root, '要處理 1')).toBeVisible()
  expect(saves(api)[3]).toMatchObject({ expect: { rev: 4 }, payload: { ...key, comment: '測試基線' } })
  await expect(comment(root)).toHaveValue('測試已確認')
  await expect(undo(root)).toBeDisabled()
  await expect(redo(root)).toBeDisabled()
  await button(root, '要處理 1').click()
  const issue = page.getByRole('alertdialog', { name: '需要處理' })
  await expect(issue).toContainText('測試已確認')
  await expect(issue).toContainText('測試基線')
  await button(issue, '仍要改').click()
  await expect(comment(root)).toHaveValue('測試基線')
  expect(saves(api)[4]).toMatchObject({ expect: { rev: 4 }, payload: { ...key, comment: '測試基線' } })
})

test('單人生成只在正文確實改變時記一步，他機正文與鎖更新切斷舊基線', async ({ page }) => {
  const api = await enter(page, { connected: true, generation: true, comments: [commentRow(1, { comment: '測試基線', observation: '測試觀察' })] })
  const root = await open(page)
  await expand(root)
  await expect(undo(root)).toBeDisabled()
  const generate = button(root, '幫我寫')
  await generate.click()
  await settleGeneration(page, api, 1, { error: 'WALLE_FAILED' })
  await expect(root.getByText('評語產生失敗，請重按產生')).toBeVisible()
  await expect(undo(root)).toBeDisabled()
  await generate.click()
  await settleGeneration(page, api, 2, { comment: '測試基線', motto: '測試只改箴言' })
  await expect(motto(root)).toHaveValue('測試只改箴言')
  await expect(undo(root)).toBeDisabled()
  await generate.click()
  await settleGeneration(page, api, 3, { comment: '測試生成結果', motto: '測試生成箴言' })
  await expect(comment(root)).toHaveValue('測試生成結果')
  await move(root, undo, '測試基線')
  await expect(undo(root)).toBeDisabled()
  await expect(motto(root)).toHaveValue('測試生成箴言')
  await expect.poll(() => saves(api).length).toBe(1)
  await queueCount(page, 0)
  const remote = api.updateFromAnotherDevice('comment.save', 1, { comment: '測試外部改寫', comment_locked: true })
  await page.evaluate(async row => {
    await window.__pptTest.studentMode.writeRows([row])
    const redo = [...document.querySelectorAll('.ppt-comments__comment-controls > button')].find(node => node.textContent === '重做')
    redo.click()
  }, remote)
  await expect(comment(root)).toHaveValue('測試外部改寫')
  await expect(redo(root)).toBeDisabled()
  expect(saves(api)).toHaveLength(1)
  await button(root, '解除鎖定評語').click()
  await expect(comment(root)).toBeEnabled()
  await expect(redo(root)).toBeDisabled()
  await edit(root, '測試新基線後')
  await move(root, undo, '測試外部改寫')
  await queueCount(page, 0)
  await comment(root).fill('測試上鎖前草稿')
  const locked = api.updateFromAnotherDevice('comment.set_lock', 1, { comment_locked: true })
  await page.evaluate(async row => {
    await window.__pptTest.studentMode.writeRows([row])
    document.activeElement.blur()
  }, locked)
  await expect(comment(root)).toBeDisabled()
  await expect(comment(root)).toHaveValue('測試上鎖前草稿')
  await queueCount(page, 0)
  await button(root, '解除鎖定評語').click()
  await expect(comment(root)).toBeEnabled()
  await expect(comment(root)).toHaveValue('測試上鎖前草稿')
  await comment(root).focus()
  await comment(root).press('Tab')
  await expect.poll(() => saves(api).at(-1).payload.comment).toBe('測試上鎖前草稿')
})

test('晚到建議稿留草稿與游標，採用失敗或拒收沒有快照，確認採用後可復原且建議稿不復活', async ({ page }) => {
  const api = await enter(page, { connected: true, generation: true, comments: [commentRow(1, { comment: '測試基線', observation: '測試觀察' })] })
  const root = await open(page)
  await expand(root)
  await expect(undo(root)).toBeDisabled()
  await button(root, '幫我寫').click()
  await expect.poll(() => requests(api).length).toBe(1)
  await comment(root).fill('測試草稿')
  await comment(root).evaluate(node => node.setSelectionRange(2, 2))
  await settleGeneration(page, api, 1, { comment: '測試建議', motto: '測試建議箴言' }, { asSuggestion: true })
  const adopt = button(root, '用建議稿')
  await expect(adopt).toBeVisible()
  await expect(comment(root)).toHaveValue('測試草稿')
  expect(await comment(root).evaluate(node => node.selectionStart)).toBe(2)
  expect(saves(api)).toHaveLength(0)
  await comment(root).press('Tab')
  await expect.poll(() => saves(api).length).toBe(1)
  await queueCount(page, 0)
  await blockStorage(page)
  await adopt.click()
  await expect(root.getByText('沒有存進這台裝置')).toBeVisible()
  expect(saves(api)).toHaveLength(1)
  await unblock(page)
  api.reject('STALE_STATE')
  await adopt.click()
  await expect(button(root, '要處理 1')).toBeVisible()
  await expect(comment(root)).toHaveValue('測試草稿')
  await expect(redo(root)).toBeDisabled()
  await button(root, '要處理 1').click()
  await button(page.getByRole('alertdialog', { name: '需要處理' }), '不改了').click()
  await adopt.click()
  await expect(adopt).toHaveCount(0)
  await expect(comment(root)).toHaveValue('測試建議')
  await move(root, undo, '測試草稿')
  await expect(adopt).toHaveCount(0)
  await expect(motto(root)).toHaveValue('測試建議箴言')
  await expect.poll(() => saves(api).length).toBe(4)
  expect(saves(api).map(op => op.payload.comment)).toEqual(['測試草稿', '測試建議', '測試建議', '測試草稿'])
})

test('複製即時草稿與鎖定正文，保留純文字，空值隱藏且兩類失敗可原地重試', async ({ page }) => {
  await enter(page, { comments: [commentRow(2, { comment: ' 測試鎖定\n=原樣 ', comment_locked: true })] })
  await fakeClipboard(page)
  const root = await open(page)
  await expand(root)
  await expect(copy(root)).toHaveCount(0)
  const draft = ' 測試草稿\n=字面符號 @ 測試 '
  await comment(root).fill(draft)
  await copy(root).evaluate(node => node.click())
  await expect(root.getByRole('status').getByText('已複製評語')).toHaveCount(1)
  expect(await copied(page)).toEqual([draft])
  await queueCount(page, 0)
  await expand(root, '測試02')
  await queueCount(page, 1)
  await clipboardMode(page, 'missing')
  await copy(root).click()
  await expect(root.getByText('複製失敗，請再試')).toBeVisible()
  await expect(copy(root)).toBeFocused()
  await clipboardMode(page, 'denied')
  await copy(root).press('Space')
  await expect(root.getByText('複製失敗，請再試')).toBeVisible()
  expect(await copied(page)).toEqual([draft])
  await clipboardMode(page, 'ok')
  await copy(root).press('Enter')
  await expect(root.getByText('已複製評語')).toBeVisible()
  expect(await copied(page)).toEqual([draft, ' 測試鎖定\n=原樣 '])
  await queueCount(page, 1)
})

test('搜尋原字串、前導零與無座號，保留班級計數、排序及換期查詢，失敗保留原列', async ({ page }) => {
  const roster = DEMO_ROWS.filter(row => row.entity === 'student').map(row => {
    const i = row.value.seat_number
    if (i > 3) return { ...row, rev: row.rev + 1, value: { ...row.value, enrollment_status: 'transferred' } }
    const sample = { 1: ['測試01A', '001'], 2: ['測試０２', 2], 3: ['測試03', null] }[i]
    return { ...row, rev: row.rev + 1, value: { ...row.value, name: sample[0], seat_number: sample[1] } }
  })
  await enter(page, { comments: [...roster, commentRow(1, { observation: '測試觀察', comment: '測試已填', motto: '測試箴言', motto_locked: true }),
    commentRow(2, {}, '114-1')] })
  const root = await open(page)
  await expect(search(root)).toBeVisible()
  const all = ['001 測試01A', '2 測試０２', '測試03']
  await expect(names(root)).toHaveText(all)
  const before = await completed(root).allTextContents()
  expect(before).toEqual(['已完成 1/3', '已填紀錄 1', '已鎖定 1'])
  for (const [query, expected] of [['01A', all.slice(0, 1)], ['01a', []], ['001', all.slice(0, 1)],
    ['０２', [all[1]]], ['02', []], [' 測試', []], ['null', []], ['03', [all[2]]], ['', all]]) {
    await search(root).fill(query)
    await expect(names(root)).toHaveText(expected)
    if (!expected.length) await expect(root.getByText('找不到符合的學生')).toBeVisible()
    await expect(search(root)).toBeFocused()
    expect(await completed(root).allTextContents()).toEqual(before)
  }
  await search(root).fill('001')
  await expand(root, '測試01')
  await blockStorage(page)
  await comment(root).fill('測試保留的未存草稿')
  await search(root).fill('０２')
  await expect(root.getByText('沒有存進這台裝置')).toBeVisible()
  await expect(names(root)).toHaveText([all[0]])
  await expect(search(root)).toHaveValue('001')
  await expect(comment(root)).toHaveValue('測試保留的未存草稿')
  await unblock(page)
  await search(root).fill('０２')
  await expect(names(root)).toHaveText([all[1]])
  await expect(comment(root)).toHaveCount(0)
  const first = (await inspect(page)).queue[0]
  expect(first.payload).toEqual({ ...key, comment: '測試保留的未存草稿' })
  await term(root).selectOption('114-1')
  await expect(search(root)).toHaveValue('０２')
  await expect(names(root)).toHaveText([all[1]])
  await page.evaluate(rows => window.__pptTest.studentMode.writeRows(rows), roster.map(row => ({
    ...row, rev: row.rev + 1, value: { ...row.value, enrollment_status: 'transferred' },
  })))
  await expect(root.getByText('尚無學生資料')).toBeVisible()
  await expect(root.getByText('找不到符合的學生')).toHaveCount(0)
})

test('查詢中全班生成及兩種工作簿仍涵蓋隱藏學生與所選學期確認值', async ({ page }) => {
  const termName = '114-1'
  const api = await enter(page, { connected: true, generation: true, comments: [schoolSetting({ grade: 4, classNum: 12 }),
    commentRow(1, { observation: '測試觀察01', comment: '測試舊正文01' }, termName),
    commentRow(2, { observation: '測試觀察02', comment: '測試舊正文02' }, termName),
    commentRow(2, { comment: '測試另一學期' })] })
  const root = await open(page)
  await term(root).selectOption(termName)
  await search(root).fill('測試01')
  await expect(names(root)).toHaveText(['1 測試01'])
  await button(root, '全班一鍵生成').click()
  await settleGeneration(page, api, 1, { comment: '測試新正文01', motto: '測試箴言01' })
  await settleGeneration(page, api, 2, { comment: '測試新正文02', motto: '測試箴言02' })
  expect(requests(api).map(op => op.payload)).toEqual([1, 2].map(seat => ({ student_id: studentIdOf(seat), semester: termName })))
  await expect(button(root, '全班一鍵生成')).toBeDisabled()
  await expand(root)
  await expect(comment(root)).toHaveValue('測試新正文01')
  await expect(undo(root)).toBeEnabled()
  await button(root, '更多匯出選項').click()
  await page.evaluate(() => {
    window.__commentDownload = []
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download.endsWith('.xlsx')) return click.call(this)
      window.__commentDownload.push({
        filename: this.download,
        bytes: fetch(this.href).then(res => res.arrayBuffer()).then(bytes => [...new Uint8Array(bytes)]),
      })
    }
  })
  for (const [index, [label, sheetName, nameAddress, commentAddress, rows]] of [
    ['匯出', '日常表現與導師評語', 'D4', 'AN4', 27],
    ['匯出五欄評語', '學期評語', 'B5', 'D5', 28],
  ].entries()) {
    await button(root, label).click()
    await expect.poll(() => page.evaluate(() => window.__commentDownload.length)).toBe(index + 1)
    const bytes = await page.evaluate(index => window.__commentDownload[index].bytes, index)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(Buffer.from(bytes))
    const sheet = workbook.getWorksheet(sheetName)
    expect(sheet.rowCount).toBe(rows)
    expect(sheet.getCell(nameAddress).value).toBe('測試02')
    expect(sheet.getCell(commentAddress).value).toBe('測試新正文02')
  }
  await search(root).fill('測試02')
  await expand(root, '測試02')
  await move(root, undo, '測試舊正文02')
  await expect(undo(root)).toBeDisabled()
})

test.describe('評語操作的窄版及鍵盤', () => {
  test.use({ hasTouch: true })

  test('390 正式 M 視窗，觸控搜尋與複製，Tab 循環、停用頁籤與捲動可達', async ({ page }) => {
    await enter(page, { width: 390, comments: [commentRow(1, { comment: '測試正文'.repeat(30) })] })
    await fakeClipboard(page)
    const root = await open(page)
    await expect(root).toHaveClass(/ppt-dialog--m\b/)
    await expect(root.getByRole('heading', { name: '評語助手' })).toHaveCount(1)
    await expect(root.locator('[placeholder]')).toHaveCount(0)
    await expect(search(root)).toBeVisible()
    await expect(root).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(button(root, '關閉')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button(root, /測試25/)).toBeFocused()
    for (let i = 0; i < 9 && !await search(root).evaluate(node => node === document.activeElement); i++) await page.keyboard.press('Tab')
    await expect(search(root)).toBeFocused()
    await search(root).tap()
    await search(root).fill('不相符')
    await expect(root.getByText('找不到符合的學生')).toBeVisible()
    await shot(page, root, '搜尋無命中')
    await search(root).fill('測試01')
    await expect(names(root)).toHaveText(['1 測試01'])
    await shot(page, root, '搜尋命中')
    await search(root).press('Tab')
    await expect(button(root, /測試01/)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(comment(root)).toBeVisible()
    await edit(root, '測試長文字'.repeat(90) + '\n測試第二行')
    await expect(undo(root)).toBeEnabled()
    await undo(root).focus()
    await undo(root).press('Space')
    await expect(comment(root)).toHaveValue('測試正文'.repeat(30))
    await redo(root).focus()
    await redo(root).press('Enter')
    await expect(comment(root)).toHaveValue('測試長文字'.repeat(90) + '\n測試第二行')
    await copy(root).scrollIntoViewIfNeeded()
    await shot(page, root, '歷史展開')
    await clipboardMode(page, 'denied')
    await copy(root).tap()
    await expect(root.getByText('複製失敗，請再試')).toBeVisible()
    await root.getByText('複製失敗，請再試').scrollIntoViewIfNeeded()
    await shot(page, root, '複製失敗')
    for (const tab of ['行為', '多元表現']) {
      await root.getByRole('tab', { name: tab }).tap()
      await expect(copy(root)).toHaveCount(0)
      await expect(undo(root)).toHaveCount(0)
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement.textContent)).not.toMatch(/^(複製|復原|重做)$/)
    }
    await button(root, '關閉').tap()
    await expect(root).toHaveCount(0)
    await expect(button(page, '更多功能')).toBeFocused()
  })
})

test('桌面評語展開可操作複製與歷史', async ({ page }) => {
  await enter(page, { comments: [commentRow(1, { comment: '測試正文' })] })
  const root = await open(page)
  await expand(root)
  await edit(root, '測試新正文')
  await expect(undo(root)).toBeEnabled()
  await expect(copy(root)).toBeVisible()
  await shot(page, root, '歷史展開')
})
