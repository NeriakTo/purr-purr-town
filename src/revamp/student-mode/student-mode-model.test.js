import { describe, expect, it } from 'vitest'
import { projectRows } from '../data/predicted-data.js'
import { projectors, PROPOSAL_ENTITY } from '../ops/index.js'
import { serializeEntityKey } from '../storage/queue-storage.js'
import { cardIndex, cardState, memberGroups, receiptSubmission, sendStatus, todayTasks } from './student-mode-model.js'

const target = { task_id: '作業甲', student_id: '學生甲' }
const row = (entity, key, value, rev = 1) => ({ entity, key, entityKey: serializeEntityKey(key), value, rev })
const submission = (status = 'pending', assignment_active = true) => row('submission', target, { status, assignment_active })
const propose = (proposed_status, op_id = '提議一') => ({
  op_id, type: 'submission.propose', payload: { ...target, proposed_status }, status: 'queued',
})
const confirmation = row('confirmation', { confirmation_id: '提議已收' },
  { ...target, kind: 'leader_proposal', status: 'pending', proposed_status: 'missing' })

function status(rows, operations = [], current) {
  const projected = projectRows(rows, operations, projectors).rows
  return cardState(cardIndex(projected, operations, target.task_id), target.student_id, current)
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
    [[submission(), confirmation], '已送老師：缺交'],
  ])('%j 對應 %s', (rows, text) => {
    expect(status(rows).text).toBe(text)
  })

  it.each([
    ['on_time', '已點準時，還沒送出', true],
    ['late', '已點遲交，還沒送出', true],
    ['missing', '已點缺交，還沒送出', true],
    ['pending', '已點收回，還沒送出', false],
  ])('最後一筆 %s 依實際清單和預估顯示', (intent, text, canWithdraw) => {
    expect(status([submission(), confirmation], [propose('missing'), propose(intent, '提議二')]))
      .toMatchObject({ text, canWithdraw })
  })

  it('已收與清掉的提議各自保留語意，舊佇列不覆蓋老師結果', () => {
    const cleared = row(PROPOSAL_ENTITY, target, { proposed_status: null, op_id: null })
    expect(status([submission(), confirmation, cleared]).text).toBe('待收')
    const alreadyFixed = { op_id: '老師已記', type: 'submission.set_status', payload: { ...target, status: 'late' } }
    expect(status([submission(), confirmation], [propose('missing'), alreadyFixed]))
      .toMatchObject({ text: '遲交', kind: 'fixed' })
    const current = { rev: 2, value: { status: 'late', assignment_active: true } }
    expect(status([submission()], [], receiptSubmission({ current })).text).toBe('遲交')
    expect(receiptSubmission({ current: { rev: 3 } })).toBeNull()
  })

  it('每份同名作業各有編號，只列今日可用的作業', () => {
    const tasks = ['乙', '甲', '昨日', '作廢'].map((task_id, index) =>
      row('task', { task_id }, { title: '同名', due_on: index === 2 ? '2026-11-14' : '2026-11-15', voided: index === 3 }))
    expect(todayTasks(tasks, '2026-11-15')).toHaveLength(2)
    expect(todayTasks(tasks, '2026-11-16')).toEqual([])
  })

  it('座號排序且只保留本班仍有效的學生', () => {
    const roster = ['enrolled', 'transferred', 'home_study', 'archived'].map((enrollment_status, seat) =>
      row('student', { student_id: String(seat) }, { seat_number: seat + 1, name: '測試學生', enrollment_status }))
    const { ungrouped } = memberGroups(roster.reverse())
    expect(ungrouped.members.map(member => member.seat)).toEqual([1, 3])
  })
})

describe('學生點收的頂列', () => {
  const unrelated = { op_id: '其他操作', type: 'points.adjust' }
  it.each([
    [[unrelated], { offline: true, login: true }, false, '都送出了'],
    [[unrelated, propose('missing')], {}, false, '還沒送出 1 筆'],
    [[unrelated, propose('missing')], { offline: true }, false, '離線，連線後自動送出'],
    [[unrelated, propose('missing'), propose('late')], { stuck: 1 }, false, '還沒送出 2 筆，請交給老師'],
    [[propose('missing')], { login: true }, false, '還沒送出 1 筆，請交給老師'],
    [[], {}, true, '這個班暫時不能點收，請交給老師'],
  ])('%j、%j 對應頂列', (queue, summary, notCreated, text) => {
    expect(sendStatus(queue, summary, notCreated).text).toBe(text)
  })
})
