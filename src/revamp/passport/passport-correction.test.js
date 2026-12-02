import { describe, expect, it } from 'vitest'
import { CONFIRM, UNDO, confirmationChange, correctionConflictPaths, correctionEvidence, correctionPlan,
  correctionRefund, originalConfirmation, passportCorrectionRows } from './passport-correction.js'

const round = { id: 'round-1', number: 1, title: '測試作業1', studentId: 'student-1', taskId: 'task-1', rev: 4,
  status: 'confirmed', pendingOperations: [] }
const original = { op_id: 'confirm-1', type: CONFIRM, class_seq: 3, payload: { correction_id: round.id } }
const undo = { op_id: 'undo-1', type: UNDO, class_seq: 4, payload: { target_op_id: original.op_id } }
const receipt = status => ({
  op_id: original.op_id, status: 'committed', op_type: CONFIRM, class_seq: 3, result: { noop: false },
  changes: [{ entity: 'correction', key: { correction_id: round.id }, prev_rev: 1, rev: 2,
    prev_value: { status }, value: { status: 'confirmed' } }],
})
const snapshot = (patch = {}) => ({ operations: [original], queue: [], ...patch })
const model = (corrections = [round]) => ({ student: { enrollment_status: 'enrolled' }, corrections })
const local = status => [{ rows: [{ operation: original, original: { kind: 'committed', receipt: receipt(status) } }] }]

describe('護照訂正證據', () => {
  it('以已成立的同輪確認為準，排除已撤銷與其他輪，不採 last_op_id', () => {
    const newer = { ...original, op_id: 'confirm-2', class_seq: 5 }
    const foreign = { ...original, op_id: 'other-confirm', class_seq: 6, payload: { correction_id: 'round-2' } }
    const basis = { ...round, last_op_id: 'undo-other' }
    const evidence = correctionEvidence(snapshot({ operations: [foreign, undo, newer, original] }))
    expect(originalConfirmation(evidence, basis)).toEqual(newer)
    expect(originalConfirmation(correctionEvidence(snapshot({ operations: [foreign, undo, original] })), basis)).toBeNull()
  })

  it('只採用輪次及操作類型相符的原收據變更', () => {
    const returned = receipt('returned')
    expect(confirmationChange(returned, original, round).prev_value).toEqual({ status: 'returned' })
    expect(confirmationChange({ ...returned, op_type: UNDO }, original, round)).toBeNull()
    expect(confirmationChange({ ...returned, status: 'rejected' }, original, round)).toBeNull()
    expect(confirmationChange(returned, original, { ...round, id: 'round-2' })).toBeNull()
    expect(confirmationChange(receipt('cancelled'), original, round)).toBeNull()
  })

  it.each(['required', 'returned'])('重開時有原收據可預估 %s，無收據保留已訂正，拒絕後移除預估', previous => {
    const select = data => passportCorrectionRows(data, [round], { retained: new Set() })[0]
    const pending = snapshot({ queue: [undo] })
    expect(select(pending)).toMatchObject({ projectedStatus: 'confirmed', pending: undo })
    const evidence = { correctionBatches: local(previous) }
    expect(select({ ...pending, ...evidence })).toMatchObject({ projectedStatus: previous, pending: undo })
    expect(select(snapshot(evidence))).toMatchObject({ projectedStatus: 'confirmed', pending: undefined })
  })

  it('一般清單選最近可更正完成輪，指定目的地保留較早輪', () => {
    const newer = { ...round, id: 'round-2', number: 2 }
    const op = { ...original, op_id: 'confirm-2', class_seq: 6, payload: { correction_id: newer.id } }
    const open = { ...round, id: 'round-3', number: 3, status: 'required' }
    const rows = (focus, latest = newer) => passportCorrectionRows(snapshot({ operations: [original, op] }),
      [round, latest, open], {
      focusedId: focus, retained: new Set(),
    }).map(row => row.id)
    expect(rows()).toEqual([newer.id, open.id])
    expect(rows(undefined, { ...newer, incomplete: true })).toEqual([round.id, open.id])
    expect(rows(round.id)).toEqual([round.id, newer.id, open.id])
  })

  it('復原退回待送時，新舊輪都鎖定，拒收後回確認狀態', () => {
    const previous = { ...round, status: 'redo' }
    const next = { ...round, id: 'round-2', number: 2, status: 'required' }
    const redo = { type: 'correction.redo', op_id: 'redo-1',
      payload: { correction_id: previous.id, next_correction_id: next.id } }
    const revoking = { ...undo, payload: { target_op_id: redo.op_id } }
    const state = { operations: [redo], queue: [revoking] }
    const rows = data => passportCorrectionRows(data, [previous, next], { retained: new Set() })
    expect(rows(state).map(item => [item.id, item.pending?.op_id]))
      .toEqual([[previous.id, revoking.op_id], [next.id, revoking.op_id]])
    expect(correctionPlan(state, model([next]), next, { type: CONFIRM })).toEqual({ kind: 'changed' })
    expect(rows({ ...state, queue: [] }).map(item => [item.id, item.status, item.pending]))
      .toEqual([[next.id, 'required', undefined]])
  })

  it('寫入前比對輪次版本及待送，收據不足仍可用確知的原操作', () => {
    const base = { ...round, original }
    const plan = (data, fresh = round) => correctionPlan(data, model([fresh]), base, { type: UNDO })
    expect(plan(snapshot())).toEqual({ kind: 'ready', items: [{ type: UNDO, input: { original, receipt: undefined } }] })
    expect(plan(snapshot(), { ...round, rev: 5 })).toEqual({ kind: 'changed' })
    expect(plan(snapshot(), { ...round, taskId: 'task-2' })).toEqual({ kind: 'changed' })
    expect(plan(snapshot({ queue: [undo] }))).toEqual({ kind: 'busy' })
    expect(plan(snapshot({ operations: [original, undo] }))).toEqual({ kind: 'already_undone' })
    expect(plan(snapshot({ operations: [] }))).toEqual({ kind: 'missing_confirmation' })
  })
})

describe('護照撤銷與存摺', () => {
  const credit = {
    root: { transaction_id: 'reward-1', student_id: round.studentId, op_id: original.op_id, kind: 'rule_auto', amount: 5 },
    effectiveAmount: 3, reverse: true,
  }
  const conflict = { operation: undo, current: { reason: 'basis_changed' } }

  it('只帶到同一輪可退根獎勵與同一人同作業未結束輪', () => {
    const otherRound = { ...round, id: 'round-2', status: 'returned' }
    const candidates = [{ ...otherRound, id: 'foreign', studentId: 'student-2' }, otherRound]
    const badCredits = [
      { ...credit, root: { ...credit.root, student_id: 'student-2' } },
      { ...credit, root: { ...credit.root, op_id: 'confirm-2' } },
      { ...credit, root: { ...credit.root, amount: -5 } },
      { ...credit, reverse: false },
      { ...credit, pending: true },
    ]
    expect(correctionConflictPaths(conflict, round, candidates, { groups: badCredits })).toEqual({ open: otherRound, reward: undefined })
    expect(correctionConflictPaths(conflict, round, candidates, { groups: [...badCredits, credit] }).reward).toBe(credit)
    expect(correctionConflictPaths({ ...conflict, current: { reason: 'open_round_exists', correction_id: 'foreign' } },
      round, candidates, { groups: [credit] })).toEqual({ open: undefined, reward: false })
  })

  it('同輪成立收據依有效金額沖回，缺收據才用同操作的存摺子列', () => {
    const effects_reversed = [
      { subject_key: round.id, event: 'correction.confirmed', effective_amount: 3 },
      { subject_key: round.id, event: 'correction.overdue', effective_amount: -2 },
      { subject_key: round.id, event: 'correction.overdue', effective_amount: 0 },
      { subject_key: 'round-2', event: 'correction.confirmed', effective_amount: 5 },
    ]
    const event = { op_id: undo.op_id, type: UNDO, result: { effects_reversed } }
    const book = { groups: [{ ...credit, entries: [
      { kind: 'reversal', op_id: undo.op_id, amount: -3 },
      { kind: 'reversal', op_id: 'another-undo', amount: 5 },
    ] }] }
    expect(correctionRefund(undo, event, round, book)).toEqual([-3, 2, -0])
    expect(correctionRefund(undo, { ...event, result: { effects_reversed: [] } }, round, book)).toEqual([])
    expect(correctionRefund(undo, null, round, book)).toEqual([-3])
  })
})
