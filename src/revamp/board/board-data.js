import { useEffect, useMemo, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { createOperation, projectors } from '../ops/index.js'
import { listReadOperations, listStudentTransactions } from '../read/read-queries.js'
import { getClassStateInTransaction, listNeedsAttentionInTransaction, listOperationsInTransaction, runStorageTransaction } from '../storage/queue-storage.js'
import { ANNOUNCEMENT_COLORS, announcementActivity, orderAnnouncements, readAnnouncements } from './board-announcement.js'
import { buildBoard } from './board-model.js'
import { confirmedDutyPay, latestBoardOperations, operationTarget } from './board-status.js'
import { createBoardWriter } from './board-write.js'

const BOARD_PROJECTORS = Object.freeze({
  'duty.set': projectors['duty.set'],
  'announcement.save': projectors['announcement.save'],
  'announcement.remove': projectors['announcement.remove'],
})

async function readBoard(db, scope, date) {
  const [confirmed, queue, attention, state] = await runStorageTransaction(db,
    ['confirmedRows', 'queuedOps', 'needsAttention', 'classState'], 'readonly', tx => Promise.all([
      listConfirmedRowsInTransaction(tx, scope),
      listOperationsInTransaction(tx, scope),
      listNeedsAttentionInTransaction(tx, scope),
      getClassStateInTransaction(tx, scope),
    ]))
  const { rows } = projectRows(confirmed, queue, BOARD_PROJECTORS)
  const board = buildBoard(rows, date)
  const eligible = new Set(board.students.map(student => student.id))
  const roster = confirmed.find(row => row.entity === 'duty' && row.key.date === date && !row.incomplete)
    ?.value?.student_ids ?? []
  const eligibleRoster = roster.filter(id => eligible.has(id))
  const [operations, ...transactions] = await Promise.all([
    listReadOperations(db, scope),
    ...eligibleRoster.map(id => listStudentTransactions(db, scope, id)),
  ])
  return {
    board: { ...board, eligibleRoster }, confirmed, queue, attention, state, operations,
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
  const readRequest = useRef(null)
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
      committed(operation) {
        if (isCurrent()) setLocal(previous => ({
          scope: activeScope,
          date,
          operations: [
            ...(previous?.scope === activeScope && previous.date === date
              ? previous.operations.filter(item => operationTarget(item) !== operationTarget(operation))
              : []),
            operation,
          ],
        }))
        appStore.notifyDataChanged()
        runtime?.wake()
      },
    })
    return async (type, payload) => {
      if (!isCurrent()) return
      const fail = () => {
        if (isCurrent()) setFailure({ scope: activeScope, date, type, id: payload.announcement_id })
      }
      setFailure(null)
      try {
        const result = await create(type, payload)
        if (result && result.kind !== 'created') fail()
        return result
      } catch (error) {
        fail()
        console.error('建立布告欄操作失敗', error)
      }
    }
  }, [activeScope, date, db])

  if (!readValue || !write) return null
  if (readValue.error) throw readValue.error
  const { board, queue, attention, paid, operations, confirmed } = readValue
  const latest = latestBoardOperations(activeScope, queue, attention, submitted)
  const roster = latest.get(operationTarget({ type: 'duty.set', payload: { date } }))
  const pay = latest.get(operationTarget({ type: 'duty.pay', payload: { date } }))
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
    data: {
      ...board, paid, pendingPay: Boolean(pay?.pending), pendingRoster: Boolean(roster?.pending),
      notes: orderAnnouncements(board.notes, first),
      activity,
      rosterRejected: Boolean(roster?.rejection) || lastFailure?.type === 'duty.set',
      payRejected: Boolean(pay?.rejection) || lastFailure?.type === 'duty.pay',
    },
    actions: {
      setRoster: student_ids => write('duty.set', { date, student_ids }),
      pay: () => write('duty.pay', { date }),
      addNote: text => write('announcement.save', { text, color: ANNOUNCEMENT_COLORS[0], rotation: 0 }),
      saveNote: (announcement_id, draft) => write('announcement.save', {
        announcement_id, text: draft.text, color: draft.rawColor, rotation: draft.rawRotation, expectedRev: draft.rev,
      }),
      removeNote: (announcement_id, expectedRev) => write('announcement.remove', { announcement_id, expectedRev }),
    },
  }
}
