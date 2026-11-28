import { signed, undoUseTarget } from './passbook-model.js'

export function passbookConflicts(data, book) {
  return data.attention.flatMap(record => {
    const operation = record.operation
    const receipt = record.receipt
    if (!operation || operation.op_id !== record.op_id || receipt?.op_id !== record.op_id || receipt.status !== 'rejected') return []
    const undo = record.code === 'UNDO_CONFLICT' && operation.type === 'op.undo'
    const original = undo && book.byOp.get(operation.payload.target_op_id)
    const reason = receipt.current?.reason
    if (reason === 'item_state_changed' && ['shop.purchase', 'inventory.use'].includes(original?.type)) {
      const group = book.groups.find(group => group.item?.key.item_id === original.payload.item_id &&
        (original.type === 'inventory.use' || group.root.op_id === original.op_id))
      const state = group?.item.value.status
      const now = { held: '道具在背包', used: '道具已使用', returned: '道具已退貨' }[state]
      if (!now) return []
      return [{ id: record.op_id, card: 'item-changed', subject: group.root.reason, now, rootId: group.root.transaction_id }]
    }
    const rootId = receipt.current?.transaction_id ?? operation.payload.transaction_id
    const group = book.groups.find(group => group.root.transaction_id === rootId)
    if (!group) return []
    const laterChange = reason === 'tx_changed_later' && original?.type === 'tx.correct' && original.payload.transaction_id === rootId
    const rejectedChange = ['tx.correct', 'tx.reverse'].includes(operation.type) && operation.payload.transaction_id === rootId &&
      record.code === 'TX_ALREADY_REVERSED' && group.reversed
    if (!laterChange && !rejectedChange) return []
    if (!group.reversed && !group.correct) return []
    return [{ id: record.op_id, card: group.reversed ? 'tx-reversed' : 'tx-corrected',
      subject: group.root.reason, now: group.reversed ? '已退回' : '目前金額 ' + signed(group.effectiveAmount), rootId }]
  })
}

export function passbookConflictPaths(conflict, book, model) {
  const group = book.groups.find(group => group.root.transaction_id === conflict.rootId)
  if (!group) return {}
  if (conflict.card === 'tx-corrected' && group.correct && !group.pending) return { 'correct-again': group }
  if (conflict.card === 'tx-reversed' && group.reversed) return { 'record-adjustment': { reason: group.root.reason } }
  if (conflict.card !== 'item-changed') return {}
  const item = model.used.find(item => item.key.item_id === group.item?.key.item_id)
  const paths = {}
  if (undoUseTarget(item, book)) paths['undo-use'] = item.key.item_id
  if (group.item?.value.status !== 'returned' && !group.reversed && group.effectiveAmount < 0) {
    paths['manual-add-back'] = { amount: String(Math.abs(group.effectiveAmount)), reason: group.root.reason }
  }
  return paths
}
