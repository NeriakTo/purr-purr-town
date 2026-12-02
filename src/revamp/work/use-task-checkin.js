import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { openConnectionDialog } from '../app/connection-dialog.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { buildCheckinResult } from '../checkin-result/result-model.js'
import { readCheckinHistory } from '../checkin-result/result-storage.js'
import { mergeLocalEvidence, mergeRemoteEvidence, selectCheckinRound } from '../checkin-result/round-evidence.js'
import { checkinTaskAvailability } from '../checkin/checkin-model.js'
import { readCheckin } from '../checkin/checkin-storage.js'
import { useViewedDay } from '../journal/viewed-day.js'
import { fetchCheckinRound } from '../read/checkin-round.js'
import { getLocalLogin } from '../storage/queue-storage.js'

const emptyRounds = new Map()
const emptyRoundSnapshot = () => emptyRounds

function createRoundCache(identity) {
  let rounds = emptyRounds
  const listeners = new Set()
  return {
    identity,
    getSnapshot: () => rounds,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    save(snapshot) {
      const id = snapshot.round.roundId
      rounds = new Map(rounds).set(id, mergeRemoteEvidence(rounds.get(id), snapshot))
      for (const listener of listeners) listener()
    },
    clear() {
      if (rounds === emptyRounds) return
      rounds = emptyRounds
      for (const listener of listeners) listener()
    },
  }
}

function mainCard(opener) {
  return opener.closest('[data-ppt-task]')?.querySelector('.ppt-today-card__body') ?? opener
}

function latestKnown(rounds, taskId) {
  return selectCheckinRound(...[...rounds.values()].filter(({ round }) => round.taskId === taskId)
    .map(snapshot => ({ snapshot })))
}

function needsNewRound(snapshot, availability) {
  return snapshot?.round.restored === true && availability?.canMark &&
    !buildCheckinResult(snapshot.round, snapshot).buckets.pending
}

export function useTaskCheckin(checkin, localResult) {
  const { db, scope, page, login, dataVersion, syncInputs } = useAppState()
  const { date } = useViewedDay()
  const token = login?.token
  const requiresLogin = login?.requiresLogin === true
  const cache = useMemo(() => createRoundCache({ db, scope, page, token, requiresLogin }),
    [db, scope, page, token, requiresLogin])
  const view = useMemo(() => ({ cache, date }), [cache, date])
  const rounds = useSyncExternalStore(cache.subscribe, cache.getSnapshot, emptyRoundSnapshot)
  const [selected, setSelected] = useState(null)
  const current = useRef(null)
  const active = selected?.view === view ? selected : null

  useLayoutEffect(() => () => {
    current.current?.controller.abort()
    current.current = null
  }, [cache, date])
  useLayoutEffect(() => () => cache.clear(), [cache])

  function start(card, opener) {
    current.current?.controller.abort()
    const request = { card, opener, controller: new AbortController() }
    const signal = request.controller.signal
    request.isCurrent = () => {
      const state = appStore.getState()
      const identity = cache.identity
      return current.current === request && !signal.aborted && request.opener.isConnected &&
        state.db === identity.db && state.scope === identity.scope &&
        state.page === identity.page && state.login?.token === identity.token &&
        (state.login?.requiresLogin === true) === identity.requiresLogin
    }
    current.current = request
    return request
  }

  function show(request, type, snapshot) {
    if (!request.isCurrent()) return
    setSelected({ view, card: request.card, opener: request.opener, type, snapshot, request })
  }

  async function query(request, roundId, dialogSignal) {
    const signal = dialogSignal ? AbortSignal.any([request.controller.signal, dialogSignal]) : request.controller.signal
    if (signal.aborted || !request.isCurrent()) return { kind: 'stopped' }
    if (requiresLogin) return { kind: 'login_required' }
    if (!navigator.onLine) return { kind: 'offline' }
    if (!token) return { kind: 'route_unavailable' }
    const runtime = getSyncRuntime()
    const transport = runtime?.getCheckinRoundContext(signal)
    const response = await fetchCheckinRound(transport, { classId: scope.classId, taskId: request.card.taskId, roundId,
      includeUndoEligibility: true }, { token, signal })
    if (signal.aborted || !request.isCurrent()) return { kind: 'stopped' }
    if (response.kind === 'round') {
      const session = await getLocalLogin(db).catch(() => null)
      if (signal.aborted || !request.isCurrent()) return { kind: 'stopped' }
      if (session?.accountId !== scope.accountId || session.token !== token || session.requiresLogin) {
        cache.clear()
        setSelected(null)
        request.controller.abort()
        return { kind: 'stopped' }
      }
      cache.save(response.snapshot)
    }
    if (['login_required', 'class_forbidden', 'relay_pass_required'].includes(response.kind)) {
      cache.clear()
      if (response.kind === 'login_required') void transport?.verifyLogin(scope)
      else {
        if (response.kind === 'class_forbidden') runtime?.requestRead(scope)
        openConnectionDialog({ returnFocus: request.opener })
      }
      setSelected(null)
      request.controller.abort()
    }
    return response
  }

  async function open(card, opener, { viewOnly = false } = {}) {
    if (!db || !scope) return
    if (viewOnly && (checkin.active?.taskId === card.taskId || checkin.blocked || card.voided)) return
    const request = start(card, mainCard(opener))
    if (checkin.active?.taskId === card.taskId || checkin.blocked || card.voided) {
      return checkin.open(card, opener, request.isCurrent)
    }
    // 首次點收沿原本的建草稿交易走。交易內再次核對，以免同一時間另一分頁已完成點收。
    const saved = localResult.resultForTask(card.taskId)
    if (!viewOnly && !saved && checkin.taskAvailability(card.taskId)?.canMark) {
      setSelected(null)
      const outcome = await checkin.open(card, opener, request.isCurrent, { firstOnly: true })
      if (outcome !== 'read_result' || !request.isCurrent()) return
    }
    const [data, local] = await Promise.all([
      readCheckin(db, scope).catch(() => null),
      readCheckinHistory(db, scope, { taskId: card.taskId }).catch(() => null),
    ])
    if (!request.isCurrent()) return
    const draft = data?.drafts.get(card.taskId)
    const availability = data && checkinTaskAvailability(data.rows, card.taskId)
    const known = latestKnown(cache.getSnapshot(), card.taskId)
    // 完成點收會一併刪除草稿，所以現存草稿連同空白草稿都晚於原輪。
    if (!viewOnly && (data?.state.notCreated || draft || needsNewRound(local, availability))) {
      setSelected(null)
      return checkin.open(card, opener, request.isCurrent)
    }
    if (!viewOnly && !local && availability?.canMark) {
      setSelected(null)
      const outcome = await checkin.open(card, opener, request.isCurrent, { firstOnly: true })
      if (outcome === 'read_result' && request.isCurrent()) return open(card, opener, { viewOnly: true })
      return
    }
    if (!await checkin.leaveForView() || !request.isCurrent()) return
    const registered = local && cache.getSnapshot().get(local.round.roundId)
    const useKnown = !requiresLogin && navigator.onLine && registered && known.round.registeredSeq > registered.round.registeredSeq
    if (useKnown) {
      show(request, 'remote', known)
    } else if (local) {
      const opened = await localResult.setHidden(false, { fromCard: !draft, targetRound: local.round })
      if (!opened || !request.isCurrent()) return
      show(request, 'local', local)
    } else {
      show(request, 'loading')
    }
    if (requiresLogin) {
      if (!local) show(request, 'closed')
      return
    }

    const latest = await query(request)
    if (!request.isCurrent()) return
    if (local) {
      const id = useKnown ? known.round.roundId : local.round.roundId
      if (['round', 'empty'].includes(latest.kind) && latest.snapshot?.round.roundId !== id) {
        await query(request, id)
      }
      // 已開的輪次固定，快取內較新的輪次留給下次選卡。
      if (request.isCurrent()) request.ready = true
      return
    }
    const remote = latest.kind === 'round' ? latestKnown(cache.getSnapshot(), card.taskId) : null
    if (remote) {
      show(request, 'remote', remote)
      request.ready = true
    } else {
      // 查詢期間既有同步可能已補齊逐人資料。
      const fresh = await readCheckin(db, scope).catch(() => null)
      if (!request.isCurrent()) return
      show(request, 'overview', { hasRows: Boolean(fresh && checkinTaskAvailability(fresh.rows, card.taskId).hasRows) })
    }
  }

  const pinned = active?.snapshot?.round
  const refreshPinned = useEffectEvent(() => {
    const request = current.current
    if (!request?.ready || !request.isCurrent() || !pinned) return
    if (active.type !== 'remote' && request.refreshing) return
    request.refreshRequested = true
    if (request.refreshing) return
    request.refreshing = true
    async function update() {
      try {
        do {
          request.refreshRequested = false
          await query(request, pinned.roundId)
        } while (request.refreshRequested && request.isCurrent())
      } finally {
        request.refreshing = false
      }
    }
    void update()
  })
  useEffect(() => {
    refreshPinned()
  }, [dataVersion])
  useEffect(() => {
    const refresh = () => refreshPinned()
    window.addEventListener('online', refresh)
    return () => window.removeEventListener('online', refresh)
  }, [])
  async function closeResult() {
    const request = current.current
    if (!active || active.type === 'local') {
      const round = pinned ?? localResult.snapshot?.round
      const changed = await localResult.setHidden(true, { targetRound: round })
      if (!changed || current.current !== request) return false
    }
    current.current?.controller.abort()
    current.current = null
    setSelected(active?.type === 'remote' ? { ...active, type: 'closed', snapshot: null } : null)
    return true
  }

  function closeOverview() {
    if (!active) return
    current.current?.controller.abort()
    current.current = null
    setSelected({ ...active, type: 'closed' })
    const opener = active.opener
    if (opener.isConnected) opener.focus()
    else if (!document.querySelector('[data-ppt-dialog]')) document.querySelector('.ppt-today__publish')?.focus()
  }

  const overviewId = active?.type === 'overview' ? active.card.taskId : null
  const overviewRow = overviewId && checkin.taskRow(overviewId)
  const overviewUnavailable = Boolean(overviewRow && (overviewRow.value?.voided || overviewRow.value?.due_on !== date))
  const closeMovedOverview = useEffectEvent(() => closeOverview())
  useEffect(() => {
    if (overviewUnavailable) closeMovedOverview()
  }, [overviewUnavailable])

  const local = pinned ? localResult.resultForTask(pinned.taskId) : localResult.snapshot
  const matchingLocal = pinned && local?.round.roundId !== pinned.roundId ? null : local
  const remote = rounds.get(pinned?.roundId ?? matchingLocal?.round.roundId)
  const snapshot = mergeLocalEvidence(matchingLocal ?? (active?.type === 'local' ? active.snapshot : null), remote ?? (
    active?.type === 'remote' ? active.snapshot : null
  ))
  const isRemote = active?.type === 'remote'
  const request = active?.request
  const remoteSource = isRemote ? {
    db, token, isCurrent: request.isCurrent,
    refresh: signal => query(request, pinned.roundId, signal),
    getSnapshot: () => cache.getSnapshot().get(pinned.roundId),
  } : null
  const visible = Boolean(snapshot && (pinned || (!active && localResult.visible)))
  const overview = overviewId && !overviewUnavailable ? {
    taskId: active.card.taskId, title: active.card.title, date,
    hasRows: active.snapshot.hasRows || checkin.taskAvailability(active.card.taskId)?.hasRows,
    close: closeOverview,
    retry: () => {
      getSyncRuntime()?.requestRead(scope)
      void open(active.card, active.opener, { viewOnly: true })
    },
  } : null
  return {
    open, overview, loadingTask: active?.type === 'loading' ? active.card.taskId : null,
    knownForTask: taskId => latestKnown(rounds, taskId),
    result: {
      ...localResult, visible, cache, snapshot, remoteSource,
      model: snapshot ? buildCheckinResult(snapshot.round, { ...snapshot, offline: syncInputs.offline, remote: isRemote }) : null,
      setHidden: closeResult,
    },
  }
}
