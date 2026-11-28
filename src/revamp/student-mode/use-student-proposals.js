import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { readStudentMode, saveProposal, wakeProposalSender } from './student-mode-data.js'
import {
  cardIndex, cardState, FAILURE_TEXT, memberGroups, pairKey, pendingText,
  PROPOSAL_TYPE, rejectionCard, receiptSubmission, todayTasks,
} from './student-mode-model.js'

const REJECTION_MS = 3000
const failed = { kind: 'rejected', icon: 'warn', text: FAILURE_TEXT }

function latestRejections(data, seen, latest) {
  const rejections = new Map()
  for (const record of data.attention) {
    if (seen.has(record.op_id)) continue
    seen.add(record.op_id)
    const { payload, client_seq } = record.operation
    const target = pairKey(payload)
    if (client_seq < (latest.get(target) ?? 0) ||
        client_seq < (rejections.get(target)?.operation.client_seq ?? 0)) continue
    rejections.set(target, record)
  }
  return rejections
}

function readIsFresh(data, guard) {
  return data.readEpoch > guard.readEpoch && (data.state.readSyncedSeq ?? 0) >= data.state.seenSeq
}

// 元件按班級、日期、作業、小隊重掛。離開這組卡即清掉暫時提示與播報。
export function useStudentProposals({ active, db, data, date, taskId, team, members, intent, announce, tracking }) {
  const [notices, setNotices] = useState(new Map)
  const [blockWhileSaving, setBlockWhileSaving] = useState(new Set)
  const live = useRef(false)
  const { seen, latest, guards } = tracking
  const saving = useRef(new Set())
  const index = useMemo(() => cardIndex(data.rows, data.queue, taskId), [data.rows, data.queue, taskId])

  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  useEffect(() => {
    if (!seen.current) seen.current = new Set(data.attention.map(record => record.op_id))
    for (const op of data.queue) {
      if (op.type !== PROPOSAL_TYPE) continue
      const target = pairKey(op.payload)
      latest.set(target, Math.max(latest.get(target) ?? 0, op.client_seq))
    }
    const visible = new Map(members.map(member => [member.id, member]))
    const rejections = latestRejections(data, seen.current, latest)
    if (!rejections.size) return
    const rejected = new Map()
    let needsRead = false
    for (const [target, record] of rejections) {
      const { task_id: rejectedTask, student_id: id } = record.operation.payload
      latest.set(target, record.operation.client_seq)
      const currentIndex = rejectedTask === taskId ? index : cardIndex(data.rows, data.queue, rejectedTask)
      const current = receiptSubmission(record)
      // 只有已定或不參與的收據資料足以停用卡片。其餘情況先讀回作業與繳交狀態。
      const known = current && (!current.value.assignment_active || !['pending', 'unknown'].includes(current.value.status))
      const alreadyFixed = record.code === 'INVALID_TRANSITION' && !currentIndex.submissions.get(id)?.pendingOperations?.length &&
        cardState(currentIndex, id).kind === 'fixed'
      const guard = { current: known ? current : null, readEpoch: data.readEpoch, blocked: !known && !alreadyFixed }
      guards.set(target, guard)
      needsRead ||= guard.blocked
      if (rejectedTask !== taskId || !visible.has(id)) continue
      rejected.set(id, { ...rejectionCard(record), startedAt: Date.now(), guard })
      announce(visible.get(id), rejected.get(id).text)
    }
    setNotices(previous => new Map([...previous, ...rejected]))
    if (needsRead) getSyncRuntime()?.requestRead(active)
  }, [active, announce, data, guards, index, latest, members, seen, taskId])

  useEffect(() => {
    const ready = [...notices].filter(([, { guard }]) => !guard?.blocked || readIsFresh(data, guard))
    if (!ready.length) return undefined
    const firstEnd = Math.min(...ready.map(([, notice]) => notice.startedAt + REJECTION_MS))
    const timer = setTimeout(() => {
      const expired = ready.filter(([, notice]) => Date.now() - notice.startedAt >= REJECTION_MS)
      setNotices(previous => {
        const next = new Map(previous)
        for (const [id, notice] of expired) if (next.get(id) === notice) next.delete(id)
        return next
      })
    }, Math.max(0, firstEnd - Date.now()))
    return () => clearTimeout(timer)
  }, [data, notices])

  function viewIsCurrent() {
    const state = appStore.getState()
    return live.current && state.db === db && state.scope === active &&
      machineDate(formatDeviceDate(new Date())) === date
  }

  async function activate(member) {
    const { id } = member
    const input = { task_id: taskId, student_id: id, proposed_status: intent }
    const target = pairKey(input)
    const guard = guards.get(target)
    if (!viewIsCurrent() || notices.has(id) || saving.current.has(target) ||
        (guard?.blocked && !readIsFresh(data, guard))) return
    saving.current.add(target)
    setBlockWhileSaving(previous => new Set(previous).add(id))
    try {
      const fresh = await readStudentMode(db, active)
      if (!viewIsCurrent() || !fresh || fresh.state.notCreated || !todayTasks(fresh.rows, date).some(task => task.id === taskId)) return
      const latestGroups = memberGroups(fresh.rows)
      const currentMembers = team === null ? [...latestGroups.teams, latestGroups.ungrouped]
        : latestGroups.teams.filter(group => group.id === team)
      if (!currentMembers.some(group => group.members.some(item => item.id === id))) return
      const nextIndex = cardIndex(fresh.rows, fresh.queue, taskId)
      if (fresh.attention.some(record => !seen.current?.has(record.op_id) && pairKey(record.operation.payload) === target &&
          record.operation.client_seq >= (nextIndex.pending.get(id)?.client_seq ?? latest.get(target) ?? 0))) return
      const state = cardState(nextIndex, id, guard?.current)
      if (!(intent === 'pending' ? state.canWithdraw : state.canPropose)) return
      const result = await saveProposal(db, active, input)
      if (result.kind === 'created') {
        latest.set(target, result.operation.client_seq)
        if (viewIsCurrent()) {
          announce(member, pendingText(intent))
        }
        wakeProposalSender()
      } else if (result.code === 'CLASS_NOT_CREATED') {
        appStore.notifyDataChanged()
      } else throw new Error(result.kind)
    } catch (error) {
      console.error('儲存學生點收提議失敗', error)
      if (!viewIsCurrent()) return
      setNotices(previous => new Map(previous).set(id, { ...failed, startedAt: Date.now() }))
      announce(member, failed.text)
    } finally {
      saving.current.delete(target)
      if (live.current) setBlockWhileSaving(previous => {
        const next = new Set(previous)
        next.delete(id)
        return next
      })
    }
  }

  function statusOf(id) {
    const guard = guards.get(pairKey({ task_id: taskId, student_id: id }))
    const state = notices.get(id) ?? cardState(index, id, guard?.current)
    const disabled = data.state.notCreated || (guard?.blocked && !readIsFresh(data, guard)) ||
      !(intent === 'pending' ? state.canWithdraw : state.canPropose)
    return { ...state, disabled: disabled || blockWhileSaving.has(id) }
  }

  return { statusOf, activate }
}
