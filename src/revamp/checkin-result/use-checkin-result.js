import { useEffect, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { useViewedDay } from '../journal/viewed-day.js'
import { testResultSource } from '../testing/hooks/checkin-result.js'
import { buildCheckinResult } from './result-model.js'
import { confirmCheckinResult, startCheckinSettlementTracking } from './result-actions.js'
import { checkinRoundIsFromDay, readCheckinHistory, readCheckinResults, reopenCheckinHistoryFromCard, setCheckinHistoryVisibility } from './result-storage.js'

const noControl = { subscribe: () => () => {}, getSnapshot: () => null }
const control = typeof __PPT_TEST_HOOKS__ !== 'undefined' && __PPT_TEST_HOOKS__ ? testResultSource : noControl
startCheckinSettlementTracking(appStore, getSyncRuntime)

export function useCheckinResult(activeTaskId, roundId, enabled = true) {
  const { db, scope, dataVersion, syncInputs } = useAppState()
  const { date, today } = useViewedDay()
  const [read, setRead] = useState(null)
  const [openedOn, setOpenedOn] = useState(null)
  const fixture = useSyncExternalStore(control.subscribe, control.getSnapshot, noControl.getSnapshot)

  useEffect(() => {
    if (!enabled || !db || !scope) return undefined
    let live = true
    const load = roundId
      ? readCheckinHistory(db, scope, { roundId }).then(result => result ? [result] : [])
      : readCheckinResults(db, scope)
    load.then(
      results => { if (live) setRead({ db, scope, activeTaskId, roundId, results }) },
      () => { if (live) setRead({ db, scope, activeTaskId, roundId, results: [] }) },
    )
    return () => { live = false }
  }, [db, scope, dataVersion, activeTaskId, roundId, enabled])

  const controlled = fixture && fixture.scope === scope ? fixture : null
  const saved = read?.scope === scope && read?.db === db &&
    read?.activeTaskId === activeTaskId && read?.roundId === roundId ? read?.results : null
  const results = controlled ? [controlled] : saved ?? []
  const snapshot = roundId ? results.find(item => item.round.roundId === roundId)
    : results.find(item => !item.round.hidden)
  const round = snapshot?.round
  const visible = Boolean(round && !round.hidden && (!round.date ||
    (round.date === date && checkinRoundIsFromDay(round, today)) ||
    (openedOn?.scope === scope && openedOn?.roundId === round.roundId && openedOn.date === date && openedOn.today === today)))

  async function setHidden(next, { fromCard = false, taskId, targetRound } = {}) {
    const target = targetRound ?? (taskId === undefined ? round : resultForTask(taskId)?.round)
    if (!target || appStore.getState().scope !== scope) return false
    if (controlled) {
      controlled.setHidden(next)
      return true
    }
    try {
      const changed = fromCard ? await reopenCheckinHistoryFromCard(db, scope, target.roundId, target.taskId)
        : await setCheckinHistoryVisibility(db, scope, target.roundId, next)
      if (appStore.getState().scope !== scope) return false
      if (fromCard && !changed) return false
      setOpenedOn(next ? null : { scope, roundId: target.roundId, date, today })
      appStore.notifyDataChanged()
      return changed || target.hidden === next
    } catch {
      return false
    }
  }

  function resultForTask(taskId) {
    return results.find(item => item.round.taskId === taskId)
  }

  return {
    model: round ? buildCheckinResult(round, { ...snapshot, offline: syncInputs.offline }) : null,
    visible, setHidden, scope, resultForTask, snapshot,
    async confirm(plan, retryId) {
      if (!round || appStore.getState().scope !== scope) return 'stale'
      if (controlled) return controlled.simulate({ roundId: round.roundId, ...plan })
      const response = await confirmCheckinResult(db, scope, {
        roundId: round.roundId, plan, retryId,
        isCurrent: () => appStore.getState().scope === scope && appStore.getState().page === 'work',
      }, getSyncRuntime())
      if (response !== 'failed') appStore.notifyDataChanged()
      return response
    },
  }
}
