import { useEffect, useState } from 'react'
import { useAppState } from '../app/use-app.js'
import {
  getClassStateInTransaction, getDraftInTransaction, listNeedsAttentionInTransaction, requestResult, runStorageTransaction,
} from '../storage/queue-storage.js'
import { OVERVIEW_STORES, readOverviewInTransaction } from '../task-overview/task-overview-data.js'

export const resolutionDraft = 'village-history-resolutions'
export const historyExtraStores = ['checkInDrafts', 'needsAttention']
export const historyRowKey = (task, student) => JSON.stringify([task, student])

export async function loadHistoryGuards(tx, scope, data) {
  const [state, attention, pairs] = await Promise.all([
    getClassStateInTransaction(tx, scope), listNeedsAttentionInTransaction(tx, scope),
    getDraftInTransaction(tx, scope, resolutionDraft),
  ])
  const behind = !Number.isSafeInteger(state.readSyncedSeq) || state.readSyncedSeq < state.seenSeq
  const opIds = new Set(data.queue.map(op => op.op_id))
  const pendingPairs = (pairs ?? []).filter(pair => behind || opIds.has(pair.resolution) || opIds.has(pair.update))
  const pendingRows = new Set(pendingPairs.map(pair => historyRowKey(pair.task, pair.student)))
  const pendingEffects = new Set(data.queue.filter(op => op.type === 'legacy_effect.resolve').map(op => op.payload.effect_id))
  const activeEffects = new Map(data.effects.filter(effect => effect.status === 'legacy_unresolved')
    .map(effect => [historyRowKey(effect.task_id, effect.student_id), effect]))
  const rejectedLinks = new Map()
  for (const record of attention) {
    const { operation } = record
    if (operation.type !== 'legacy_effect.resolve' || record.code !== 'TX_NOT_REVERSIBLE') continue
    const ids = rejectedLinks.get(operation.payload.effect_id) ?? new Set()
    ids.add(operation.payload.transaction_id)
    rejectedLinks.set(operation.payload.effect_id, ids)
  }
  return {
    attention, behind, readGap: behind ? state.seenSeq : null, pendingPairs, pendingRows, activeEffects, rejectedLinks,
    blocked(card, person) {
      const key = historyRowKey(card.id, person.id)
      const effect = activeEffects.get(key)
      return pendingRows.has(key) || Boolean(effect && (behind || pendingEffects.has(effect.effect_id)))
    },
  }
}

export function legacyQuestionEffect(data, card, person) {
  if (!card.version || !card.published || !person.version || person.version.rev === 0 || data.blocked(card, person)) return
  if (person.version.after_op && !data.queue.some(op => op.op_id === person.version.after_op &&
      op.type === 'submission.set_status' && op.payload.status === 'makeup' && op.status !== 'cancelling')) return
  const effect = data.activeEffects.get(historyRowKey(card.id, person.id))
  if (!effect) return
  const rejected = data.rejectedLinks.get(effect.effect_id)
  return { ...effect, candidates: effect.candidates?.filter(item => !rejected?.has(item.transaction_id)) }
}

export function useHistoryData(db, scope) {
  const { dataVersion } = useAppState()
  const [data, setData] = useState()
  useEffect(() => {
    if (!db || !scope) return undefined
    let current = true
    runStorageTransaction(db, [...OVERVIEW_STORES, ...historyExtraStores], 'readonly', async tx => {
      const base = await readOverviewInTransaction(tx, scope)
      if (!base) return base
      const [guards, derived] = await Promise.all([
        loadHistoryGuards(tx, scope, base),
        requestResult(tx.objectStore('derivedState').get([scope.accountId, scope.classId])),
      ])
      return { ...base, ...guards, agentBatches: derived?.agent_batches ?? [] }
    }).then(
      value => { if (current) setData(value) },
      () => { if (current) setData(null) },
    )
    return () => { current = false }
  }, [dataVersion, db, scope])
  return data
}
