const deductions = new Set(['submission.missing', 'submission.late'])

export function checkinRefundAmount(operation, receipt, book) {
  const { op_id, type, payload: { task_id, student_id } } = operation
  if (receipt?.type === type && receipt.op_id === op_id && Array.isArray(receipt.result?.effects_reversed)) {
    return receipt.result.effects_reversed.reduce((amount, effect) => {
      if (!deductions.has(effect?.event) || effect.subject_key !== task_id ||
          !Number.isFinite(effect.effective_amount) || effect.effective_amount >= 0) return amount
      return amount - effect.effective_amount
    }, 0)
  }

  // 若由另一分頁送出，仍可用同一操作的沖回流水與原扣分核對。
  let amount = 0
  for (const group of book?.groups ?? []) {
    if (group.taskId !== task_id) continue
    for (const entry of group.entries) {
      if (entry.op_id === op_id && entry.student_id === student_id && entry.kind === 'reversal' &&
          Number.isFinite(entry.amount) && entry.amount > 0) amount += entry.amount
    }
  }
  return amount
}

export function checkinSaveReason(code, outcome) {
  const reasons = {
    STALE_STATE: '資料已更新，請核對目前狀態。',
    NOT_FOUND: '這份作業或村民已找不到。',
    INVALID_TRANSITION: '目前無法改成這個狀態。',
    ENTITY_INACTIVE: '這份作業或村民已停用。',
    LEGACY_EFFECT_UNRESOLVED: '這筆作業有尚未處理的舊扣分。',
  }
  return reasons[code] ?? (code ? `處理原因：${code}。` :
    outcome === 'cancelled' ? '這筆操作已取消。' : '沒有收到成立結果。')
}
