import { describe, expect, it } from 'vitest'
import { proposalRow, taskId, taskRows } from '../../../e2e/confirmation-fixture.js'
import { DEMO_ROWS, studentIdOf } from '../testing/demo/demo-class.js'
import { buildConfirmationModel, linkConfirmation, resolutionOf } from './confirmation-model.js'

const task = taskId(1)
const student = studentIdOf(1)
const payload = { task_id: task, student_id: student }
const make = (id, status, proposed) => proposalRow(id, task, student, status, proposed)
const queueProposal = (op_id, proposed_status) => ({ type: 'submission.propose', op_id,
  payload: { ...payload, proposed_status } })
const decision = (op_id, id) => ({ type: 'confirmation.confirm', op_id, payload: { confirmation_id: id } })
const linked = (id = '測試提議') => ({
  code: 'STALE_STATE', current: { proposal: { confirmation_id: id } },
  operation: { type: 'submission.set_status', payload: { ...payload, status: 'on_time', only_if_no_proposal: true } },
})
const build = (confirmations, queue = [], patch = []) => buildConfirmationModel({
  rows: [
    ...DEMO_ROWS,
    ...taskRows(1).filter(row => !patch.some(other => other.entity === row.entity && JSON.stringify(other.key) === JSON.stringify(row.key))),
    ...patch, ...confirmations,
  ], queue,
})

describe('學生提議與處置的同班快照', () => {
  it('依作業和學生去重，已結案與小野排除，最新未送出提議遮住舊列', () => {
    const old = make('舊', 'pending')
    const current = { ...make('新', 'pending', 'late'), value: { ...make('新', 'pending', 'late').value, created_at: '2026-12-03T00:00:00Z' } }
    const held = { ...make('小野', 'pending'), value: { ...old.value, kind: 'agent_held' } }
    const rows = [old, current, held, make('已駁回', 'rejected'), make('被取代', 'superseded')]
    expect(build(rows)).toMatchObject({ count: 1, entries: [{ id: '新', proposed: 'late' }] })
    expect(build(rows, [queueProposal('待送', 'missing')])).toMatchObject({
      count: 0, entries: [{ id: '待送', pending: true }],
    })
    expect(build(rows, [queueProposal('待送收回', 'pending')])).toMatchObject({
      count: 0, entries: [{ id: '待送收回', pending: true }],
    })
  })

  it('老師待送鎖原筆，資料未載齊不推算，正式已定的舊提議不算待辦', () => {
    const proposal = make('測試提議', 'pending')
    const submission = taskRows(1)[1]
    expect(build([proposal], [decision('老師決定', '測試提議')])).toMatchObject({
      count: 0, entries: [{ id: '測試提議', pending: true }],
    })
    expect(build([proposal], [], [{ ...submission, incomplete: true }])).toMatchObject({ count: 0, needsRead: true })
    expect(build([proposal], [], [{ ...submission, value: { ...submission.value, status: 'on_time' } }])).toMatchObject({
      count: 0, entries: [],
    })
  })

  it('來源只接受可核對的自動準時，改點取代或替代尚待處理皆不能結案', () => {
    const pending = make('測試提議', 'pending')
    expect(linkConfirmation(linked(), [pending])).toMatchObject({ id: '測試提議', ...payload })
    expect(linkConfirmation({ ...linked(), operation: { type: 'submission.propose', payload } }, [pending])).toBeNull()
    expect(linkConfirmation(linked(), [proposalRow('測試提議', task, studentIdOf(2))])).toBeNull()

    const terminal = make('測試提議', 'confirmed')
    terminal.value.processed_op_id = '老師決定'
    const source = linkConfirmation(linked(), [pending])
    expect(resolutionOf(build([terminal]), source)).toMatchObject({ status: 'confirmed' })
    expect(resolutionOf(build([terminal, make('替代', 'pending')]), source)).toBeNull()
    expect(resolutionOf(build([terminal], [queueProposal('稍晚點選', 'on_time')]), source)).toBeNull()

    const superseded = { ...terminal, value: { ...terminal.value, status: 'superseded' } }
    expect(resolutionOf(build([superseded]), source)).toBeNull()
    const readMark = { type: 'submission.set_status', op_id: '老師決定', payload: { ...payload, status: 'leave' } }
    expect(resolutionOf(build([superseded]), source, readMark)).toMatchObject({ status: 'superseded', mark: 'leave' })
    expect(resolutionOf(build([superseded]), source, { ...readMark, type: 'submission.propose' })).toBeNull()
    expect(resolutionOf(build([superseded, make('替代', 'pending')]), source, readMark)).toBeNull()
    const submission = taskRows(1)[1]
    expect(resolutionOf(build([superseded], [], [{ ...submission, rev: 2, last_op_id: '老師決定',
      value: { ...submission.value, status: 'leave' } }]), source)).toMatchObject({ status: 'superseded', mark: 'leave' })
  })
})
