export function importOperationResult(data, operation, receipt) {
  if (receipt === '成立') return receipt
  const id = operation.op_id
  if (data?.attention.some(entry => entry.operation.op_id === id) ||
      data?.assessmentAttention.some(entry => entry.operation.op_id === id)) return '拒收'
  if (data?.stream.some(entry => entry.op_id === id) ||
      data?.confirmed.some(row => !row.incomplete && row.last_op_id === id)) return '成立'
  return data?.queued.some(entry => entry.op_id === id) ? '待送' : '結果待確認'
}
