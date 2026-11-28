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
  const failedType = failure?.scope === activeScope && failure?.date === date ? failure.type : null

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
      setFailure(null)
      try {
        const result = await create(type, payload)
        if (result && result.kind !== 'created' && isCurrent()) setFailure({ scope: activeScope, date, type })
        return result
      } catch (error) {
        if (isCurrent()) setFailure({ scope: activeScope, date, type })
        console.error('建立布告欄操作失敗', error)
      }
    }
  }, [activeScope, date, db])

  if (!readValue || !write) return null
  if (readValue.error) throw readValue.error
  const { board, queue, attention, paid } = readValue
  // 剛建列與重新讀到佇列之間也要停用按鈕。資料重讀後以正式佇列與待處理為準。
  const latest = latestBoardOperations(activeScope, queue, attention, submitted)
  const roster = latest.get(operationTarget({ type: 'duty.set', payload: { date } }))
  const pay = latest.get(operationTarget({ type: 'duty.pay', payload: { date } }))
  return {
    ...readValue, latest, write, failedType,
    data: {
      ...board, paid, pendingPay: Boolean(pay?.pending), pendingRoster: Boolean(roster?.pending),
      rosterRejected: Boolean(roster?.rejection) || failedType === 'duty.set',
      payRejected: Boolean(pay?.rejection) || failedType === 'duty.pay',
    },
    actions: {
      setRoster: student_ids => write('duty.set', { date, student_ids }),
      pay: () => write('duty.pay', { date }),
    },
  }
}
