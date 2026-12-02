import { describe, expect, it } from 'vitest'
import { projectRows } from '../data/predicted-data.js'
import { projectors } from '../ops/index.js'
import { serializeEntityKey } from '../storage/queue-storage.js'
import { cardIndex, cardState, memberGroups, pairKey, receiptSubmission, sendStatus, todayTasks } from './student-mode-model.js'

const target = { task_id: '作業甲', student_id: '學生甲' }
const row = (entity, key, value, rev = 1) => ({ entity, key, entityKey: serializeEntityKey(key), value, rev })
const submission = (status = 'pending', assignment_active = true) => row('submission', target, { status, assignment_active })
const mark = (status, op_id = '點收一') => ({
  op_id, type: 'submission.set_status', payload: { ...target, status }, status: 'queued',
})
const confirmation = row('confirmation', { confirmation_id: '提議已收' },
  { ...target, kind: 'leader_proposal', status: 'pending', proposed_status: 'missing' })

function status(rows, operations = [], current) {
  const projected = projectRows(rows, operations, projectors).rows
  return cardState(cardIndex(projected, new Set(operations.map(op => op.op_id)), target.task_id), target.student_id, current)
}

describe('學生點收的卡片狀態', () => {
  it.each([
    [[], '沒有這份作業'],
    [[submission('pending', false)], '沒有這份作業'],
    [[submission('unknown')], '待收'],
    [[submission('on_time')], '準時'],
    [[submission('late')], '遲交'],
    [[submission('missing')], '缺交'],
    [[submission('leave')], '請假'],
    [[submission('exempt')], '免交'],
    [[submission('makeup')], '補交'],
    [[submission(), confirmation], '待收'],
  ])('%j 對應 %s', (rows, text) => {
    expect(status(rows).text).toBe(text)
  })

  it.each([
    ['on_time', '準時，待送', true],
    ['late', '遲交，待送', true],
    ['missing', '缺交，待送', true],
    ['pending', '待收，待送', false],
  ])('最後一筆 %s 依實際清單和預估顯示', (intent, text, canWithdraw) => {
    expect(status([submission(), confirmation], [mark('missing'), mark(intent, '點收二')]))
      .toMatchObject({ text, canWithdraw })
  })

  it('本次已成立可改，老師最新結果與其他作業的待送沒有改點資格', () => {
    const row = { ...submission('missing'), rev: 2, last_op_id: '學生原筆', pendingOperations: [] }
    const state = (rows, ids) => cardState(cardIndex(rows, new Set(ids), target.task_id), target.student_id)
    expect(state([row, confirmation], ['學生原筆']))
      .toMatchObject({ text: '缺交', kind: 'fixed', canMark: true, canWithdraw: true })
    expect(state([{ ...row, rev: 3, last_op_id: '老師已記' }], ['學生原筆']))
      .toMatchObject({ text: '缺交', kind: 'fixed', canMark: false, canWithdraw: false })
    const current = { rev: 3, value: { status: 'late', assignment_active: true } }
    expect(status([submission()], [], receiptSubmission({ current })))
      .toMatchObject({ text: '遲交', canWithdraw: false })
    expect(receiptSubmission({ current: { rev: 3 } })).toBeNull()
  })

  it('每份同名作業各有編號，只列今日可用的作業', () => {
    const tasks = ['乙', '甲', '昨日', '作廢'].map((task_id, index) =>
      row('task', { task_id }, { title: '同名', due_on: index === 2 ? '2026-11-14' : '2026-11-15', voided: index === 3 }))
    expect(todayTasks(tasks, '2026-11-15')).toHaveLength(2)
    expect(todayTasks(tasks, '2026-11-16')).toEqual([])
  })

  it('曾直記的同筆由老師改回待收時仍停用，拒收而原版本未變則可再點', () => {
    const owned = new Set(['學生原筆'])
    const bases = { [pairKey(target)]: 1 }
    const state = (rev, last_op_id) => cardState(cardIndex([
      { ...submission(), rev, last_op_id, pendingOperations: [] },
    ], owned, target.task_id, bases), target.student_id)
    expect(state(3, '老師已記')).toMatchObject({ text: '待收', canMark: false, canWithdraw: false })
    expect(state(3, '學生原筆')).toMatchObject({ text: '待收', canMark: true, canWithdraw: false })
    expect(state(1, undefined)).toMatchObject({ text: '待收', canMark: true, canWithdraw: false })
  })

  it('座號排序且只保留本班仍有效的學生', () => {
    const roster = ['enrolled', 'transferred', 'home_study', 'archived'].map((enrollment_status, seat) =>
      row('student', { student_id: String(seat) }, { seat_number: seat + 1, name: '測試學生', enrollment_status }))
    const { ungrouped } = memberGroups(roster.reverse())
    expect(ungrouped.members.map(member => member.seat)).toEqual([1, 3])
  })
})

describe('學生點收的頂列', () => {
  const roster = new Set([target.student_id])

  it.each([
    [[], { offline: true, login: true }, false, '都送出了', 'ok'],
    [[mark('missing')], {}, false, '還沒送出 1 位', 'up'],
    [[mark('missing')], { offline: true }, false, '離線，連線後自動送出', 'ex'],
    [[mark('missing'), mark('late', '點收二')], { stuck: 1 }, false, '還沒送出 1 位', 'warn'],
    [[mark('missing')], { login: true }, false, '還沒送出 1 位', 'warn'],
    [[], {}, true, '這個班暫時不能點收，請交給老師', 'warn'],
  ])('%j、%j 對應頂列', (queue, summary, notCreated, text, icon) => {
    expect(sendStatus(queue, summary, notCreated, roster)).toEqual({ text, icon })
  })
})

describe('學生點收與今日任務共用的作業順序', () => {
  it('先比發布日，再比含頁碼的作業名，同名照作業編號', () => {
    const date = '2026-11-15'
    const task = (task_id, title, page_text, published_on = date) =>
      row('task', { task_id }, { title, page_text, due_on: date, published_on })
    const tasks = [
      task('a', '數學習作', 'p.12'), task('c', '國語習作', '第 3 課'),
      task('z', '數學考卷', null, '2026-11-14'), task('b', '國語習作', '第 3 課'),
    ]
    expect(todayTasks(tasks, date)).toEqual([
      { id: 'z', title: '數學考卷' }, { id: 'b', title: '國語習作 第 3 課' },
      { id: 'c', title: '國語習作 第 3 課' }, { id: 'a', title: '數學習作 p.12' },
    ])
  })
})

describe('學生點收的待送人數', () => {
  const roster = new Set([target.student_id, '學生乙'])
  const forStudent = (student_id, item) => ({ ...item, payload: { ...item.payload, student_id } })

  it('同一位學生三次操作算一位', () => {
    const queue = [mark('missing'), mark('late', '點收二'), mark('pending', '點收三')]
    expect(sendStatus(queue, {}, false, roster)).toEqual({ text: '還沒送出 1 位', icon: 'up' })
  })

  it('兩位學生四次操作算兩位', () => {
    const queue = [
      mark('on_time'), forStudent('學生乙', mark('missing', '點收二')),
      forStudent('學生乙', mark('late', '點收三')), mark('pending', '點收四'),
    ]
    expect(sendStatus(queue, { pause: true }, false, roster)).toEqual({ text: '還沒送出 2 位', icon: 'warn' })
  })

  it('對不到學生的項目各算一位', () => {
    const queue = [
      { op_id: '點收一' }, { op_id: '點收二', payload: {} }, forStudent('', mark('late', '點收三')),
      forStudent('不在名冊的學生', mark('missing', '點收四')), forStudent('不在名冊的學生', mark('late', '點收五')),
    ]
    expect(sendStatus(queue, {}, false, roster)).toEqual({ text: '還沒送出 5 位', icon: 'up' })
  })
})
