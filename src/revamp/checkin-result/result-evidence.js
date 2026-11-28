const deductions = new Set(['submission.missing', 'submission.late'])
const quest = 'daily_quest.complete'

function total(effects, field, match) {
  if (!Array.isArray(effects) || effects.some(effect => typeof effect?.event !== 'string')) return null
  const values = effects.filter(match).map(effect => effect[field])
  return values.every(Number.isSafeInteger) ? values.reduce((sum, amount) => sum + amount, 0) : null
}

export function receiptAmounts(receipt, taskId, undo = false) {
  const match = effect => deductions.has(effect.event) && effect.subject_key === taskId
  const added = total(receipt?.result?.effects_added, 'amount', match)
  const reversed = total(receipt?.result?.effects_reversed, 'effective_amount', match)
  const rewardAdded = total(receipt?.result?.effects_added, 'amount', effect => effect.event === quest)
  const rewardReversed = total(receipt?.result?.effects_reversed, 'effective_amount', effect => effect.event === quest)
  return {
    deduction: added === null || reversed === null ? null : (undo ? added - reversed : reversed - added),
    reward: rewardAdded === null || rewardReversed === null ? null : rewardAdded - rewardReversed,
  }
}

function undoWarning(warnings) {
  const warning = warnings?.find(item => item.code === 'UNDO_EFFECT_MANUALLY_CHANGED')
  if (warning?.case === 'already_reversed') return '這筆扣分你先前已經單獨退回，這次沒有再退'
  if (warning?.case === 'amount_changed' && Number.isSafeInteger(warning.amount)) {
    if (warning.amount === 0) return '這筆扣分你先前改成 0，這次沒有點數變動'
    if (Number.isSafeInteger(warning.original_amount)) {
      return `這筆扣分你先前改過金額（原本 ${Math.abs(warning.original_amount)}，改成 ${Math.abs(warning.amount)}），已照改過的金額一起退回`
    }
  }
}

export function applyResultSettlement(row, taskId, event) {
  const { op_id: opId, kind, receipt, reason, inAttention } = event
  if (kind === 'held') return row
  const code = receipt?.code ?? reason
  if (row.opId === opId) {
    const original = kind === 'committed'
      ? { phase: 'committed', receipt, ...receiptAmounts(receipt, taskId) }
      : kind === 'cancelled' ? { phase: 'cancelled' }
        : rejectedOriginal(row, code, receipt, inAttention)
    return { ...row, original }
  }
  const undoneTarget = kind === 'committed' ? receipt?.result?.undo?.target_op_id : null
  if (undoneTarget && undoneTarget !== row.opId) return row
  if (row.undo?.opId !== opId && undoneTarget !== row.opId) return row
  const { automatic, estimatedDeduction } = row.undo ?? {}
  const undo = { opId, automatic, estimatedDeduction, receipt, code }
  if (kind === 'committed') {
    return { ...row, undo: { ...undo, phase: 'committed', warning: undoWarning(receipt?.warnings),
      ...receiptAmounts(receipt, taskId, true) } }
  }
  if (code === 'ALREADY_UNDONE') return { ...row, undo: { ...undo, phase: 'already-undone' } }
  if (code === 'ENTITY_INACTIVE') return { ...row, undo: { ...undo, phase: 'inactive' } }
  if (kind === 'cancelled') return { ...row, undo: { ...undo, phase: 'cancelled', retryable: true } }
  return { ...row, undo: { ...undo, phase: 'conflict' } }
}

function rejectedOriginal(row, code, receipt, inAttention) {
  if (!receipt || receipt.status !== 'rejected') return { phase: 'undecided', code }
  const proposalConflict = row.automatic && code === 'STALE_STATE' && Boolean(receipt.current?.proposal?.confirmation_id)
  const reason = proposalConflict ? '已有待確認的提議' : code === 'STALE_STATE' ? '資料已更新' : undefined
  return { phase: 'rejected', code, receipt, inAttention, proposalConflict, reason }
}
