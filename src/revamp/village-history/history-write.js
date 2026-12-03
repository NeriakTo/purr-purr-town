import { saveDraftInTransaction, StorageError } from '../storage/queue-storage.js'
import { enqueueOverview, estimateStatusDeduction, sameVersion } from '../task-overview/task-overview-write.js'
import { findTask } from '../task-overview/task-overview-data.js'
import { historyCandidates, historyDay, historyPlan, sameHistoryBasis } from './history-model.js'
import { historyExtraStores, historyRowKey, loadHistoryGuards, resolutionDraft } from './history-data.js'

export const staleHistory = () => new StorageError('HISTORY_STALE', '已有較新的紀錄')
export const HISTORY_CHANGED = '已有較新的紀錄，請核對目前狀態。'

function statusItem(card, person, status) {
  return { type: 'submission.set_status', input: { task_id: card.id, student_id: person.id, status } }
}

export function checkHistoryTask(data, card) {
  const current = findTask(data, card.id)
  if (!current || current.voided || current.due >= historyDay() || !sameVersion(current.version, card.version)) {
    throw staleHistory()
  }
  return current
}

export function checkHistoryPerson(card, person, expect) {
  const current = card.people.find(candidate => candidate.id === person.id)
  if (!sameHistoryBasis(current, person) || !sameVersion(current.version, expect)) throw staleHistory()
  return current
}

export async function changeHistoryStatus(context, card, people, status) {
  const plan = historyPlan(people, status)
  if (!plan.allowed.length) return { kind: 'empty', plan }
  let estimates
  const result = await enqueueOverview(context, plan.allowed.map(person => statusItem(card, person, status)),
    async (data, operations, tx) => {
      const current = checkHistoryTask(data, card)
      const guards = await loadHistoryGuards(tx, context.scope, data)
      estimates = plan.allowed.map((person, index) => {
        const row = checkHistoryPerson(current, person, operations[index].expect)
        if (guards.blocked(current, row)) throw staleHistory()
        return estimateStatusDeduction(data, row, status)
      })
    }, historyExtraStores)
  return { ...result, plan, estimates }
}

const sameCandidate = (current, previous) => current.transaction_id === previous.transaction_id &&
  current.effective_amount === previous.effective_amount && current.effective_at === previous.effective_at &&
  current.reason === previous.reason && current.default_listed === previous.default_listed

export async function answerLegacyEffect(context, card, person, status, effect, answer) {
  return enqueueLegacyEffectChange(context, card, person, status, effect, answer, (data, expect) => {
    const current = checkHistoryTask(data, card)
    return { current, row: checkHistoryPerson(current, person, expect) }
  })
}

export async function enqueueLegacyEffectChange(context, card, person, status, effect, answer, checkSource) {
  const { resolution, candidate, event } = answer
  const first = { type: 'legacy_effect.resolve', input: {
    effect_id: effect.effect_id, task_id: card.id, student_id: person.id, status: person.status, resolution,
    ...(candidate ? { transaction_id: candidate.transaction_id } : {}), ...(event ? { event } : {}),
  } }
  const result = await enqueueOverview(context, [first, statusItem(card, person, status)],
    async (data, [resolve, update], tx) => {
      const { current, row } = checkSource(data, resolve.expect)
      const guard = await loadHistoryGuards(tx, context.scope, data)
      const liveEffect = guard.activeEffects.get(historyRowKey(card.id, person.id))
      const confirmed = data.confirmed.find(item => item.entity === 'submission' &&
        item.key.task_id === card.id && item.key.student_id === person.id)
      if (!confirmed || confirmed.incomplete || !Number.isSafeInteger(confirmed.rev) || confirmed.rev < 1 ||
          status === row.status || status === 'makeup' || guard.blocked(current, row) ||
          !row.restricted || liveEffect?.effect_id !== effect.effect_id ||
          (row.version.after_op && !data.queue.some(op => op.op_id === row.version.after_op &&
            op.status !== 'cancelling' && op.type === 'submission.set_status' && op.payload.status === 'makeup' &&
            op.payload.task_id === card.id && op.payload.student_id === person.id)) ||
          !sameVersion(update.expect, { after_op: resolve.op_id })) throw staleHistory()
      if (candidate && (guard.rejectedLinks.get(effect.effect_id)?.has(candidate.transaction_id) ||
          !historyCandidates(liveEffect, current.published, true).some(item => sameCandidate(item, candidate)))) {
        throw staleHistory()
      }

      await saveDraftInTransaction(tx, context.scope, resolutionDraft, [...guard.pendingPairs, {
        task: card.id, student: person.id, resolution: resolve.op_id, update: update.op_id,
      }])
      if (!context.isActive()) throw staleHistory()
    }, historyExtraStores)
  return { ...result, estimates: [null, null] }
}
