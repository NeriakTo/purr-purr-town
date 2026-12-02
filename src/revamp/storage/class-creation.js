import { getClassStateInTransaction, saveClassStateInTransaction } from './queue-storage.js'

const blockingCodes = new Set(['CLASS_FORBIDDEN', 'INVALID_OP_ID', 'OP_ID_REUSED'])

// 每筆證據只屬於原始建班。已列班和已成立的結果都不能被後到的否定回應取代。
export async function recordClassCreationAction(tx, scope, operation, action) {
  if (operation.type !== 'class.create') return undefined
  const { createOpId, classCreation } = await getClassStateInTransaction(tx, scope)
  if (!classCreation || createOpId !== operation.op_id) return undefined
  const { receipt, code, type } = action
  if (type === 'undecided' || (receipt?.op_type != null && receipt.op_type !== 'class.create')) return false
  const committed = receipt?.status === 'committed'
  if (classCreation.outcome === 'committed' || (classCreation.listed && !committed)) return false
  const blocked = blockingCodes.has(code) || ['start_cancel', 'needs_attention', 'remove_and_read'].includes(type) ||
    ['rejected', 'cancelled'].includes(receipt?.status)
  if (!committed && (!blocked || classCreation.outcome === 'blocked')) return false
  await saveClassStateInTransaction(tx, scope, {
    classCreation: {
      ...classCreation,
      outcome: committed ? 'committed' : 'blocked',
      evidenceRevision: (classCreation.evidenceRevision ?? 0) + 1,
      evidence: receipt ? {
        op_id: receipt.op_id, status: receipt.status, code: receipt.code, class_seq: receipt.class_seq,
        ...(committed && { result: receipt.result }),
      } : { op_id: operation.op_id, code },
    },
  })
  return true
}

export function creationAwaitsServer(state) {
  const creation = state.classCreation
  return Boolean(creation && !creation.listed && creation.outcome !== 'committed')
}
