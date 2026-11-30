// A round owns its original student rows. Evidence is keyed by the original operation;
// later edits and unrelated operations cannot add or replace rows.
const pending = {
  queued: null,
  sending: '送出中',
  retry: '還沒送成，稍後自動再試',
  login: '等重新登入',
  paused: '同步暫停',
  blocked: '卡住',
}

function disposition(state, label, group, next = {}) {
  return { state, label, group, ...next }
}

export function describeResultRow(row, { restored = false, notCreated = false, offline = false, remote = false } = {}) {
  const original = row.original ?? { phase: 'unknown' }
  const undo = (restored || remote) && original.phase === 'committed' ? row.undo : null
  if (original.phase === 'rejected') {
    const proposalConflict = row.automatic && original.proposalConflict
    const confirmation = proposalConflict && !original.handled
    const label = !proposalConflict ? '沒送成' :
      original.handled ? '沒有成立，已處理' : restored ? '沒有成立，不用復原' : '需要處理'
    const group = !proposalConflict ? 'failed' : confirmation ? 'attention' : null
    return disposition('rejected', label, group, {
      reason: original.reason,
      path: confirmation ? 'confirmation' : null,
      eligible: remote ? null : 'uncommitted',
    })
  }
  if (original.phase === 'cancelled') {
    return disposition('cancelled', '已放棄，沒有送出', 'abandoned')
  }
  if (original.phase === 'cancelling' || undo?.phase === 'cancelling') {
    const reason = offline || original.offline || undo?.offline ? '連線後才會完成' : null
    return disposition('cancelling', '放棄中，等伺服器回覆', 'pending', {
      reason, estimated: true, deduction: undo ? undo.estimatedDeduction : row.estimatedDeduction,
    })
  }
  if (undo?.phase === 'awaiting-reread') {
    return disposition('awaiting-reread', '尚未確認', 'pending')
  }
  if (undo?.phase === 'committed' || undo?.phase === 'already-undone') {
    return disposition('undone', undo.phase === 'already-undone' ? '這一筆已經復原過' : '已復原', 'undone', {
      reason: undo.phase === 'already-undone' && undo.refreshed ? '已重新讀取' : undo.warning,
      deduction: undo.deduction, reward: undo.reward,
    })
  }
  if (undo?.phase === 'conflict' || undo?.phase === 'inactive') {
    const retry = undo.retryable && !notCreated && (!remote || row.undoCode === 'OK')
    const inactive = undo.phase === 'inactive'
    const path = retry ? 'retry' : inactive ? 'restore' : undo.blocked ? 'blocked' : null
    const group = path === 'retry' || path === 'blocked' ? 'attention' : null
    return disposition(undo.phase, inactive ? '要先恢復' : '撤不了', group, {
      reason: undo.reason,
      path,
      remainingDeduction: Object.hasOwn(undo, 'remainingDeduction') ? undo.remainingDeduction : original.deduction,
    })
  }
  if (undo && Object.hasOwn(pending, undo.phase)) {
    return disposition('undo-pending',
      undo.automatic ? '這一筆其實已經送到並成立' : '復原待送', 'pending', {
        note: undo.automatic ? '已自動存一筆復原：復原待送' : null,
        reason: pending[undo.phase], path: null,
        deduction: undo.estimatedDeduction, estimated: true,
      })
  }
  if (original.phase === 'committed') {
    if (restored && row.abandonRequested && !undo) {
      return disposition('auto-needed', '這一筆其實已經送到並成立', 'pending')
    }
    return disposition('committed', '已成立', restored && !remote ? null : 'established', {
      eligible: notCreated || (remote && row.undoCode !== 'OK') ||
        row.undo?.phase === 'committed' || row.undo?.phase === 'already-undone' ? null : 'restore',
      deduction: restored && !remote ? undefined : original.deduction,
      reward: restored && !remote ? undefined : original.reward,
    })
  }
  if (Object.hasOwn(pending, original.phase)) {
    return disposition('pending', '待送', 'pending', {
      reason: pending[original.phase], eligible: remote || original.canAbandon === false ? null : 'abandon',
      path: null,
      deduction: restored ? undefined : row.estimatedDeduction, estimated: true,
    })
  }
  return disposition('unknown', '尚未確認', null)
}

function sumKnown(rows, field) {
  if (!rows.length || rows.some(row => !Number.isSafeInteger(row.result[field]))) return null
  return rows.reduce((total, row) => total + row.result[field], 0)
}

const priority = { attention: 0, pending: 1 }

export function buildCheckinResult(round, { notCreated = false, restored = round.restored === true, offline = false, remote = false } = {}) {
  restored ||= remote && round.rows.some(row => row.undo)
  const rows = round.rows.map(row => ({ ...row, result: describeResultRow(row, { restored, notCreated, offline, remote }) }))
  rows.sort((a, b) => (priority[a.result.group] ?? 2) - (priority[b.result.group] ?? 2) ||
    (a.seat ?? Infinity) - (b.seat ?? Infinity) || a.opId.localeCompare(b.opId))
  const buckets = { established: 0, undone: 0, abandoned: 0, pending: 0, attention: 0, failed: 0 }
  const confirmation = { restore: 0, abandon: 0, uncommitted: 0 }
  let onTime = 0
  let missing = 0
  for (const row of rows) {
    const { group, eligible } = row.result
    if (group) buckets[group]++
    if (eligible && (!restored || eligible !== 'uncommitted')) confirmation[eligible]++
    if (!remote || group === 'established') {
      if (row.mark === 'on_time') onTime++
      if (row.mark === 'missing') missing++
    }
  }
  const unconfirmed = rows.filter(row => row.result.state === 'unknown').length
  const effects = rows.filter(row => remote && restored ? row.result.state === 'undone'
    : ['established', 'pending', 'undone'].includes(row.result.group))
  const blocked = rows.filter(row => row.result.state === 'conflict')
  const rewards = rows.filter(row => restored ? row.result.state === 'undone'
    : row.result.state === 'committed')
  return {
    round, restored, remote, rows, onTime, missing, buckets, confirmation, unconfirmed,
    estimated: effects.some(row => row.result.estimated),
    deduction: unconfirmed && !(remote && restored) ? null : sumKnown(effects, 'deduction'),
    reward: unconfirmed && !(remote && restored) ? null : sumKnown(rewards, 'reward'),
    remainingDeduction: sumKnown(blocked, 'remainingDeduction'),
    canOpenConfirm: remote ? confirmation.restore > 0 : (!restored || confirmation.restore > 0),
  }
}

export function planResultConfirmation(model, retryId) {
  const targets = model.rows.filter(row => retryId ? row.opId === retryId : true)
  const plan = { restore: [], abandon: [], uncommitted: [] }
  for (const row of targets) {
    const action = retryId && row.result.path === 'retry' ? 'restore' : row.result.eligible
    if (action && (!model.restored || action === 'restore')) plan[action].push(row.opId)
  }
  return plan
}
