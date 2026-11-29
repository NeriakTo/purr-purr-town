export function selectCheckinRound(...reads) {
  let latest
  for (const { snapshot } of reads) {
    if (snapshot && (!latest || snapshot.round.registeredSeq >= latest.round.registeredSeq)) latest = snapshot
  }
  return latest
}

// 已讀到的正式收據可補新讀取暫缺的證據。取消、拒絕及成立在後端都有固定收據。
export function mergeRemoteEvidence(known, incoming) {
  if (!known) return incoming
  if (known.classSeq > incoming.classSeq) return known
  const previous = new Map(known.round.rows.map(row => [row.opId, row]))
  return { ...incoming, round: { ...incoming.round, rows: incoming.round.rows.map(row => {
    const prior = previous.get(row.opId)
    return { ...row, original: row.original ?? prior?.original, undo: row.undo ?? prior?.undo }
  }) } }
}

export function mergeLocalEvidence(local, remote) {
  if (!local || !remote || local.round.roundId !== remote.round.roundId) return local ?? remote
  const evidence = new Map(remote.round.rows.map(row => [row.opId, row]))
  return {
    ...local,
    round: { ...local.round, rows: local.round.rows.map(row => {
      const proof = evidence.get(row.opId)
      if (!proof) return row
      const original = proof.original?.receipt || proof.original?.phase === 'cancelled'
        ? { ...proof.original, handled: row.original?.handled, inAttention: row.original?.inAttention }
        : row.original
      // 本機仍在途的復原走原來的流程，收到正式復原收據時以收據結案。
      return { ...row, original, undo: proof.undo ?? row.undo }
    }) },
  }
}
