import process from 'node:process'
import { expect } from '@playwright/test'
import { readE2eSettings } from '../scripts/e2e/settings.js'
import { createPinVerifier } from '../src/revamp/pin/pin-data.js'
import { DEMO_ROWS, DEMO_SCOPE } from '../src/revamp/testing/demo/demo-class.js'
import { batch, diff, instant, member, student } from './agent-history-classroom-fixture.js'
import { assessmentRow, historicalTerm } from './comment-assessment-editor-fixture.js'
import { commentRow, semester } from './comments-fixture.js'

const { apiOrigin } = readE2eSettings(process.env)
export const batchId = '合成正式紀錄'
export const longObservation = '合成' + '觀'.repeat(2498) + '\n' + '察'.repeat(2499)
export const longComment = '合成' + '評'.repeat(297) + '\n'
export const commentMember = (type, changes, seat = 1, term = semester) =>
  member(type, changes, { student: student(seat), student_id: student(seat).id, semester: term })
export const commentChanges = [
  diff('comment', longComment, '合成新評語'),
  diff('observation', longObservation, '合成新觀察'),
  diff('motto', '合成同值箴言', '合成同值箴言'),
]
export const behaviorChanges = [
  diff('respect_suggestion', '', '合成新建議'),
  diff('respect_1', '部分符合', '完全符合'),
]
export const recordsChanges = [diff('group_activity', '合成原活動\n合成續行', '合成新活動')]
export const standardMembers = [
  commentMember('comment.save', commentChanges),
  commentMember('comment.set_lock', [diff('comment_locked', true, false)]),
  commentMember('comment_assessment.save', behaviorChanges),
]
const termRow = { entity: 'setting', key: { key: 'currentSemester' }, rev: 1, value: { value: semester } }
const defaultRows = [
  commentRow(1, Object.fromEntries(commentChanges.map(({ field, after }) => [field, after]))),
  commentRow(1, { observation: '合成歷史學期' }, historicalTerm),
  assessmentRow(1, { respect_1: '完全符合', respect_suggestion: '合成新建議', group_activity: '合成新活動' }),
]
const address = row => JSON.stringify([row.entity, row.key])
const entityOf = type => type === 'comment_assessment.save' ? 'comment_assessment' : 'comment'
const writeTypes = new Set(standardMembers.map(({ type }) => type))

export async function enterCommentHistory(page, { members = standardMembers, batches = [batch(batchId, members)],
  rows = defaultRows, roster = DEMO_ROWS, section = 'work', pin = false, connected = true } = {}) {
  let seq = 2
  let offline = false
  const reject = new Set()
  const sent = []
  const operations = []
  const snapshot = new Map([...roster, termRow, ...rows].map(row => [address(row), row]))
  function update(type, seatId, fields, opId = crypto.randomUUID(), term = semester) {
    const entity = entityOf(type)
    const key = { student_id: seatId, semester: term }
    const previous = snapshot.get(address({ entity, key }))
    const row = { entity, key, rev: (previous?.rev ?? 0) + 1, last_op_id: opId, value: { ...previous?.value, ...fields } }
    snapshot.set(address(row), row)
    operations.push({ op_id: opId, type, actor_kind: 'teacher', class_seq: ++seq, payload: { ...key, ...fields } })
    return row
  }
  await page.clock.setFixedTime(new Date(instant))
  await page.context().route(apiOrigin + '/api/v2/**', async route => {
    if (offline) return route.abort()
    const path = new URL(route.request().url()).pathname
    const body = route.request().postDataJSON()
    const reply = json => route.fulfill({ json: { server_time: instant, ...json } })
    if (path.endsWith('/read/classes')) return reply({ classes: [], comment_quick_tags: [] })
    if (/\/read\/(state|changes)$/.test(path)) {
      return reply({
        class_id: body.class_id, class_seq: seq, rows: [...snapshot.values()], payroll: [], legacy_effects: [],
        agent_batches: body.class_id === DEMO_SCOPE.classId ? batches : [],
        ...(path.endsWith('/state') ? { operations: { items: operations, next: null }, transactions: { items: [], next: null } } :
          { full: false, since_seq: body.since_seq, operations: operations.filter(op => op.class_seq > body.since_seq), transactions: [] }),
      })
    }
    if (!path.endsWith('/ops')) return route.abort()
    const receipts = body.ops.map(op => {
      expect(writeTypes.has(op.type)).toBe(true)
      sent.push(op)
      const { student_id, semester: term, ...fields } = op.payload
      const key = { student_id, semester: term }
      const prior = snapshot.get(address({ entity: entityOf(op.type), key }))
      const receipt = { op_id: op.op_id, replayed: false, warnings: [],
        result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] } }
      if (reject.delete(op.type)) return { ...receipt, status: 'rejected', code: 'STALE_STATE', changes: [],
        class_seq: null, committed_at: null, current: { rev: prior?.rev ?? 0, value: prior?.value ?? null } }
      const row = update(op.type, student_id, fields, op.op_id, term)
      return { ...receipt, status: 'committed', code: 'OK', class_seq: seq, committed_at: instant,
        changes: [{ ...row, prev_rev: prior?.rev ?? 0, prev_value: prior?.value ?? null }] }
    })
    return reply({ receipts, class_seq: seq })
  })
  await page.goto('./')
  await page.waitForFunction(() => Boolean(window.__pptTest?.studentMode))
  await page.evaluate(async ({ section, rows, connected }) => {
    const { demoClass, board, shell } = window.__pptTest
    await demoClass.enter()
    await board.loadConfirmed({ rows, class_seq: 2, ...(connected && { token: 'a'.repeat(64) }) })
    shell.navigate(section)
  }, { section, rows: [...snapshot.values()], connected })
  await expect(page.locator('.ppt-class-name')).toHaveText('測試班')
  if (pin) await page.evaluate(async ({ accountId, verifier }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('ppt-revamp')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('accountSettings', 'readwrite')
        tx.objectStore('accountSettings').put({ status: 'set', ...verifier }, [accountId, 'teacherPin'])
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }, { accountId: DEMO_SCOPE.accountId, verifier: await createPinVerifier('2468') })
  return { sent, rejectNext: type => reject.add(type), offline: value => { offline = value },
    update: (type, fields, seat = 1) => update(type, student(seat).id, fields),
    sync: row => page.evaluate(row => window.__pptTest.studentMode.writeRows([row]), row),
  }
}
