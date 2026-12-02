export const HISTORY_STORE = 'checkInHistory'

export function historyRounds(record) {
  if (!record) return []
  // 舊紀錄的班級鍵與最近寫入的一輪保留原欄位，其餘作業放在同一筆。
  const { otherRounds = [], ...latest } = record
  return [latest, ...otherRounds]
}

export function awaitingAutomaticUndo(row) {
  return row.abandonRequested && !row.abandonOnly && !row.undo &&
    (!row.original || row.original.phase === 'committed' ||
      row.original.phase === 'undecided')
}
