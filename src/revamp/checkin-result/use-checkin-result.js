import { useEffect, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { useViewedDay } from '../journal/viewed-day.js'
import { testResultSource } from '../testing/hooks/checkin-result.js'
import { buildCheckinResult } from './result-model.js'
import { confirmCheckinResult, startCheckinSettlementTracking } from './result-actions.js'
import { checkinRoundIsFromDay, readCheckinHistory, reopenCheckinHistoryFromCard, setCheckinHistoryVisibility } from './result-storage.js'

const noControl = { subscribe: () => () => {}, getSnapshot: () => null }
const control = typeof __PPT_TEST_HOOKS__ !== 'undefined' && __PPT_TEST_HOOKS__ ? testResultSource : noControl
startCheckinSettlementTracking(appStore, getSyncRuntime)

export function useCheckinResult(activeTaskId) {
  const { db, scope, dataVersion, syncInputs } = useAppState()
  const { date, today } = useViewedDay()
  const [read, setRead] = useState(null)
  const [visibility, setVisibility] = useState(null)
  const [openedOn, setOpenedOn] = useState(null)
  const fixture = useSyncExternalStore(control.subscribe, control.getSnapshot, noControl.getSnapshot)

  useEffect(() => {
    if (!db || !scope) return undefined
    let live = true
    readCheckinHistory(db, scope).then(
      snapshot => { if (live) setRead({ db, scope, activeTaskId, snapshot }) },
      () => { if (live) setRead({ db, scope, activeTaskId, snapshot: null }) },
    )
    return () => { live = false }
  }, [db, scope, dataVersion, activeTaskId])

  const controlled = fixture && fixture.scope === scope ? fixture : null
  const saved = read && read.scope === scope && read.db === db && read.activeTaskId === activeTaskId ? read.snapshot : null
  const snapshot = controlled ?? saved
  const round = snapshot?.round
  const hidden = visibility && visibility.source === round && visibility.scope === scope ? visibility.hidden : round?.hidden
  const visible = Boolean(round && !hidden && (!round.date ||
    (round.date === date && checkinRoundIsFromDay(round, today)) ||
    (openedOn?.scope === scope && openedOn?.roundId === round.roundId && openedOn.date === date && openedOn.today === today)))

  async function setHidden(next, { fromCard = false } = {}) {
    if (!round || appStore.getState().scope !== scope) return false
    if (controlled) {
      controlled.setHidden(next)
      return true
    }
    try {
      const changed = fromCard ? await reopenCheckinHistoryFromCard(db, scope, round.roundId, round.taskId, date, today)
        : await setCheckinHistoryVisibility(db, scope, round.roundId, next)
      if (appStore.getState().scope !== scope) return false
      if (fromCard && !changed) return false
      setVisibility({ source: round, scope, hidden: next })
      setOpenedOn(next ? null : { scope, roundId: round.roundId, date, today })
      appStore.notifyDataChanged()
      return changed || round.hidden === next
    } catch {
      return false
    }
  }

  return {
    model: round ? buildCheckinResult(round, { ...snapshot, offline: syncInputs.offline }) : null,
    visible, setHidden, scope,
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
