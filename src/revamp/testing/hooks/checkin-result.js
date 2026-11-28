import { appStore } from '../../app/app-store.js'

export const name = 'checkinResult'

const listeners = /* @__PURE__ */ new Set()
let snapshot = null

export const testResultSource = {
  getSnapshot: () => snapshot,
  subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

function publish(value) {
  snapshot = value
  for (const listener of listeners) listener()
}

const proposalReason = '送出前學生點收剛送來提議，這位沒有記成準時，請到待確認處理'
const reasonInactive = '請先把這位學生改回在學'
const reasonBlocked = '繳交狀態後來被改過'
const zero = { deduction: 0, reward: 0 }

function student(seat, { noPending, notCreated, pointValue }) {
  const mark = [1, 9, 14, 19, 21].includes(seat) ? 'missing' : seat === 5 ? 'leave' : seat === 15 ? 'late' : 'on_time'
  const estimatedDeduction = mark === 'missing' ? pointValue : 0
  const rejected = seat === 6 || (notCreated && noPending)
  const pending = !noPending && (notCreated || seat >= 21 && seat <= 23)
  const original = rejected
    ? { phase: 'rejected', reason: seat === 6 ? proposalReason : null, proposalConflict: seat === 6, handled: seat !== 6 }
    : pending ? { phase: seat === 23 ? 'retry' : 'queued' }
    : { phase: 'committed', deduction: estimatedDeduction, reward: seat === 25 ? 5 : 0 }
  return {
    opId: `checkin-example-op-${seat}`, studentId: `checkin-example-student-${seat}`,
    name: seat === 7 ? '樣本第七位村民的極長姓名測試' : `樣本${String(seat).padStart(2, '0')}`,
    seat, mark, automatic: mark === 'on_time', estimatedDeduction, original,
  }
}

function restoreRow(row) {
  switch (row.seat) {
    case 9: return { ...row, undo: { phase: 'conflict', reason: reasonBlocked,
      blocked: { card: 'status-changed', now: '補交，另一台裝置已修改', who: '樣本老師', hiddenPaths: ['change-status'] } } }
    case 12: return { ...row, undo: { phase: 'already-undone', refreshed: true, deduction: 0, reward: 0 } }
    case 14: return { ...row, undo: { phase: 'committed', ...zero,
      warning: '這筆扣分你先前已經單獨退回，這次沒有再退' } }
    case 17: return { ...row, undo: { phase: 'sending', estimatedDeduction: 0 } }
    case 19: return { ...row, undo: { phase: 'queued', estimatedDeduction: 20 } }
    case 20: return { ...row, undo: { phase: 'inactive', reason: reasonInactive } }
    default: return { ...row, undo: { phase: 'committed', deduction: row.estimatedDeduction, reward: row.seat === 25 ? -5 : 0 } }
  }
}

function abandonRow(row, notCreated) {
  if (row.seat === 22) return { ...row, original: { phase: 'cancelled' } }
  if (row.seat === 23 && !notCreated) {
    return { ...row, original: { phase: 'committed', ...zero }, undo: { phase: 'queued', automatic: true, estimatedDeduction: 0 } }
  }
  return { ...row, original: { phase: 'cancelling', offline: true } }
}

export function create() {
  return Object.freeze({
    show({ taskId, title, count = 25, notCreated = false, noPending = false, failOnce = false, pointValue = 20 }) {
      const { scope } = appStore.getState()
      if (!scope) throw new Error('測試班級尚未選取')
      let mustFail = failOnce
      const round = {
        ...scope, roundId: 'checkin-example-round', batchId: 'checkin-example-batch',
        createdAt: Date.parse('2026-11-28T02:42:00Z'), taskId, title, restored: false, hidden: false,
        rows: Array.from({ length: count }, (_, index) => student(index + 1, { noPending, notCreated, pointValue })),
      }
      publish({
        round, scope, notCreated,
        setHidden(hidden) { publish({ ...snapshot, round: { ...snapshot.round, hidden } }) },
        simulate(plan) {
          if (snapshot?.scope !== scope || snapshot.round.roundId !== plan.roundId) return 'stale'
          if (mustFail) {
            mustFail = false
            return 'failed'
          }
          const restore = new Set(plan.restore)
          const abandon = new Set(plan.abandon)
          const rows = snapshot.round.rows.map(row => restore.has(row.opId) ? restoreRow(row)
            : abandon.has(row.opId) ? abandonRow(row, notCreated) : row)
          publish({ ...snapshot, round: { ...snapshot.round, restored: true, rows } })
          return 'updated'
        },
      })
    },
    clear() { publish(null) },
  })
}
