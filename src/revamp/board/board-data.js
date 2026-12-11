import { useEffect, useMemo, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRows, listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { createOperation, projectors } from '../ops/index.js'
import { listReadOperations, listStudentTransactions } from '../read/read-queries.js'
import { getClassStateInTransaction, listNeedsAttentionInTransaction, listOperationsInTransaction, runStorageTransaction } from '../storage/queue-storage.js'
import { ANNOUNCEMENT_COLORS, announcementActivity, orderAnnouncements, readAnnouncements } from './board-announcement.js'
import { dutyJobOperation, dutyJobPayload, dutyJobTarget } from './board-duty-job.js'
import { buildBoard } from './board-model.js'
import { summarizeDutyPayReceipt } from './board-pay-receipt.js'
import { classWriteMessages } from '../data/class-write-policy.js'
import { confirmedDutyPay, latestBoardOperations, operationTarget } from './board-status.js'
import { createBoardWriter } from './board-write.js'

const BOARD_PROJECTORS = Object.freeze({
  'class.create': projectors['class.create'],
  'duty.set': projectors['duty.set'],
  'setting.set': projectors['setting.set'],
  'announcement.save': projectors['announcement.save'],
  'announcement.remove': projectors['announcement.remove'],
})

function dutyContext(rows, scope, date, board) {
  const duty = rows.find(row => row.entity === 'duty' && row.key.date === date && !row.incomplete)
  const classroom = rows.find(row => row.entity === 'class' && row.key.class_id === scope.classId && !row.incomplete)
  const cutoverDate = classroom?.value?.cutover_date
  const eligible = new Set(board.students.map(student => student.id))
  const eligibleRoster = (duty?.value?.student_ids ?? []).filter(id => eligible.has(id))
  const historicalTarget = cutoverDate && date < cutoverDate && board.jobId && eligibleRoster.length
    ? JSON.stringify([cutoverDate, duty.rev, board.jobId, eligibleRoster]) : null
  return { eligibleRoster, historicalTarget }
}

function hasNewerDutyPay(operations, original) {
  const settled = operations.find(operation => operation.op_id === original.op_id)
  return settled && operations.some(operation => operation.type === original.type &&
    operation.payload.date === original.payload.date && operation.class_seq > settled.class_seq)
}

async function readBoard(db, scope, date) {
  const [confirmed, queue, attention, state] = await runStorageTransaction(db,
    ['confirmedRows', 'queuedOps', 'needsAttention', 'classState'], 'readonly', tx => Promise.all([
      listConfirmedRowsInTransaction(tx, scope),
      listOperationsInTransaction(tx, scope),
      listNeedsAttentionInTransaction(tx, scope),
      getClassStateInTransaction(tx, scope),
    ]))
  const { rows } = projectRows(confirmed, withLocalClassCreation(queue, state), BOARD_PROJECTORS)
  const board = buildBoard(rows, date)
  const removedAnnouncements = new Map(rows.filter(row => row.entity === 'announcement' && row.value?.removed)
    .map(row => [row.key.announcement_id, row]))
  const { eligibleRoster, historicalTarget } = dutyContext(confirmed, scope, date, board)
  const [operations, ...transactions] = await Promise.all([
    listReadOperations(db, scope),
    ...eligibleRoster.map(id => listStudentTransactions(db, scope, id)),
  ])
  return {
    board: { ...board, eligibleRoster, removedAnnouncements }, confirmed, queue, attention, state, operations, historicalTarget,
    paid: confirmedDutyPay(scope, date, operations, transactions.flat()),
  }
}

const fallbackOptions = { randomUUID: () => globalThis.crypto.randomUUID(), now: () => Date.now() }

export function useBoardData(scope, date) {
  const { db, scope: currentScope, dataVersion } = useAppState()
  const activeScope = scope === currentScope ? scope : null
  const [read, setRead] = useState(null)
  const [local, setLocal] = useState(null)
  const [failure, setFailure] = useState(null)
  const [receipt, setReceipt] = useState(null)
  const readRequest = useRef(null)
  const payAttempt = useRef(null)
  const visit = useMemo(() => ({ scope: activeScope, date, db }), [activeScope, date, db])
  const readValue = read?.scope === activeScope && read?.date === date ? read.value : null
  const submitted = local?.scope === activeScope && local?.date === date ? local.operations : []
  const lastFailure = failure?.scope === activeScope && failure?.date === date ? failure : null

  useEffect(() => {
    if (!db || !activeScope) return
    let alive = true
    readBoard(db, activeScope, date).then(value => {
      if (alive) setRead({ scope: activeScope, date, value })
    }, error => {
      if (alive) setRead({ scope: activeScope, date, value: { error } })
    })
    return () => { alive = false }
  }, [activeScope, dataVersion, date, db])

  const seenSeq = readValue?.state?.seenSeq
  const readSyncedSeq = readValue?.state?.readSyncedSeq ?? 0
  useEffect(() => {
    if (!activeScope || !(seenSeq > readSyncedSeq)) return
    if (readRequest.current?.scope === activeScope && readRequest.current.seq === seenSeq) return
    readRequest.current = { scope: activeScope, seq: seenSeq }
    getSyncRuntime()?.requestRead(activeScope)
  }, [activeScope, readSyncedSeq, seenSeq])

  const write = useMemo(() => {
    if (!db || !activeScope) return null
    const runtime = getSyncRuntime()
    const isCurrent = () => appStore.getState().scope === activeScope &&
      machineDate(formatDeviceDate(new Date())) === date
    const create = createBoardWriter({
      db, scope: activeScope, isCurrent, create: createOperation,
      options: runtime?.operationOptions ?? fallbackOptions,
    })
    return async (type, payload, historicalTarget, original) => {
      if (!isCurrent()) return
      const fail = () => {
        if (isCurrent()) setFailure({ scope: activeScope, date, type, id: payload.announcement_id })
      }
      setFailure(null)
      try {
        const validate = original && (async () => {
          const [rows, operations] = await Promise.all([
            listConfirmedRows(db, activeScope), listReadOperations(db, activeScope),
          ])
          const current = dutyContext(rows, activeScope, date, buildBoard(rows, date))
          return payAttempt.current === original && current.historicalTarget === original.historicalTarget &&
            !hasNewerDutyPay(operations, original.operation)
        })
        const result = await create(type, payload, validate)
        if (!result) return
        if (result.kind === 'created') {
          const { operation } = result
          if (isCurrent()) {
            if (type === 'duty.pay') payAttempt.current = { visit, operation, historicalTarget }
            setLocal(previous => ({
              scope: activeScope,
              date,
              operations: [
                ...(previous?.scope === activeScope && previous.date === date
                  ? previous.operations.filter(item => operationTarget(item) !== operationTarget(operation))
                  : []),
                operation,
              ],
            }))
          }
          appStore.notifyDataChanged()
          runtime?.wake()
        } else if (classWriteMessages[result.code]) {
          if (isCurrent()) appStore.notifyDataChanged()
        } else fail()
        return result
      } catch (error) {
        fail()
        console.error('建立布告欄操作失敗', error)
      }
    }
  }, [activeScope, date, db, visit])

  useEffect(() => {
    if (!write) return
    return getSyncRuntime()?.subscribeReceipt(event => {
      if (appStore.getState().scope !== activeScope || machineDate(formatDeviceDate(new Date())) !== date) return
      const original = payAttempt.current
      const summary = original?.visit === visit && summarizeDutyPayReceipt(activeScope, date, original.operation, event)
      if (!summary) return
      setReceipt({
        original, summary,
        confirm: () => write('duty.pay', { date, include_legacy_periods: true }, null, original),
      })
    })
  }, [activeScope, date, visit, write])

  if (!readValue || !db || !activeScope) return null
  if (readValue.error) throw readValue.error
  const { board, queue, attention, paid, operations, confirmed, historicalTarget } = readValue
  const latest = latestBoardOperations(activeScope, queue, attention, submitted)
  const dutyJob = latest.get(dutyJobTarget(dutyJobOperation, dutyJobPayload()))
  const roster = latest.get(operationTarget({ type: 'duty.set', payload: { date } }))
  const pay = latest.get(operationTarget({ type: 'duty.pay', payload: { date } }))
  const currentReceipt = receipt?.original.visit === visit &&
    pay?.operation.op_id === receipt.original.operation.op_id && !pay.pending && !pay.rejection &&
    !hasNewerDutyPay(operations, pay.operation) ? receipt : null
  const historical = currentReceipt?.summary.legacy && historicalTarget &&
    historicalTarget === currentReceipt.original.historicalTarget && !roster?.pending ? currentReceipt : null
  const announcements = new Map(confirmed.filter(row => row.entity === 'announcement')
    .map(row => [row.key.announcement_id, row]))
  const { first, latest: readLatest } = readAnnouncements(activeScope, operations)
  const activity = announcementActivity(latest, announcements, readLatest)
  if (lastFailure?.type === 'announcement.save') activity.push({
    id: lastFailure.id, kind: lastFailure.id ? 'saveRejected' : 'addRejected', opId: null,
  })
  if (lastFailure?.type === 'announcement.remove') activity.push({
    id: lastFailure.id, kind: 'removeRejected', opId: null,
  })
  return {
    historical,
    data: {
      ...board, paid, pendingPay: Boolean(pay?.pending), pendingRoster: Boolean(roster?.pending),
      pendingJob: Boolean(dutyJob?.pending),
      jobRejected: Boolean(dutyJob?.rejection) || lastFailure?.type === dutyJobOperation,
      payReceipt: currentReceipt?.summary,
      notes: orderAnnouncements(board.notes, first),
      activity,
      rosterRejected: Boolean(roster?.rejection) || lastFailure?.type === 'duty.set',
      payRejected: Boolean(pay?.rejection) || lastFailure?.type === 'duty.pay',
    },
    actions: {
      selectJob: id => write(dutyJobOperation, dutyJobPayload(id)),
      setRoster: student_ids => write('duty.set', { date, student_ids }),
      pay: () => write('duty.pay', { date }, historicalTarget),
      addNote: text => write('announcement.save', { text, color: ANNOUNCEMENT_COLORS[0], rotation: 0 }),
      saveNote: (announcement_id, draft) => write('announcement.save', {
        announcement_id, text: draft.text, color: draft.rawColor, rotation: draft.rawRotation, expectedRev: draft.rev,
      }),
      removeNote: (announcement_id, expectedRev) => write('announcement.remove', { announcement_id, expectedRev }),
    },
  }
}
