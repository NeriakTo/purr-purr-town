import { useEffect, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { createSubmissionProposal, projectors } from '../ops/index.js'
import { getLocalSessionState } from '../session/session.js'
import { summarizeSync } from '../status/sync-summary.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, runStorageTransaction,
} from '../storage/queue-storage.js'
import { PROPOSAL_TYPE, sameScope } from './student-mode-model.js'

const ENTITIES = ['class', 'task', 'student', 'group', 'submission', 'confirmation']
const STORES = ['confirmedRows', 'queuedOps', 'needsAttention', 'classState', 'localLogin']
const PROJECTORS = Object.fromEntries([
  PROPOSAL_TYPE, 'submission.set_status', 'class.create', 'class.update_info',
  'task.create', 'task.update', 'task.void', 'task.restore',
].map(type => [type, projectors[type]]))
const OPTIONS = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }

export async function readStudentMode(db, scope) {
  const [confirmed, queue, attention, state, login] = await runStorageTransaction(db, STORES, 'readonly', tx =>
    Promise.all([
      Promise.all(ENTITIES.map(entity => listConfirmedRowsByEntityInTransaction(tx, scope, entity))),
      listOperationsInTransaction(tx, scope),
      listNeedsAttentionInTransaction(tx, scope),
      getClassStateInTransaction(tx, scope),
      getLocalLoginInTransaction(tx),
    ]))
  if (login?.accountId !== scope.accountId) return null
  const { rows } = projectRows(confirmed.flat(), queue, PROJECTORS)
  return {
    rows, queue, state, login,
    attention: attention.filter(record => record.operation?.type === PROPOSAL_TYPE),
  }
}

export function useStudentModeData(scope) {
  const { db, scope: currentScope, dataVersion, syncInputs } = useAppState()
  const [snapshot, setSnapshot] = useState(null)
  const [minute, setMinute] = useState(0)
  const [readEpoch, setReadEpoch] = useState(0)
  const [settlements, setSettlements] = useState(0)
  const active = sameScope(scope, currentScope) ? currentScope : null

  useEffect(() => {
    const timer = setInterval(() => setMinute(value => value + 1), 60_000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!active) return undefined
    const runtime = getSyncRuntime()
    const unsubscribeSettled = runtime?.subscribeSettled(event => {
      if (sameScope(event, active)) setSettlements(value => value + 1)
    })
    const unsubscribeRead = runtime?.subscribeReadState(event => {
      if (sameScope(event, active) && event.status === 'idle' && !event.pending && event.result?.kind === 'success') {
        setReadEpoch(value => value + 1)
      }
    })
    return () => { unsubscribeSettled?.(); unsubscribeRead?.() }
  }, [active])

  useEffect(() => {
    if (!db || !active) return undefined
    let live = true
    readStudentMode(db, active).then(
      value => { if (live) setSnapshot({ db, scope: active, value: value && { ...value, readEpoch, now: Date.now() } }) },
      error => {
        if (live) {
          console.error('讀取學生點收資料失敗', error)
          setSnapshot({ db, scope: active, value: null })
        }
      },
    )
    return () => { live = false }
  }, [active, dataVersion, db, minute, readEpoch, settlements])

  const data = snapshot?.db === db && snapshot?.scope === active ? snapshot.value : null
  const summary = data ? summarizeSync({
    operations: data.queue, needsAttention: data.attention,
    ...syncInputs, now: data.now, sessionState: getLocalSessionState(data.login, data.now),
  }) : null
  return { active, db, data, summary }
}

export function saveProposal(db, scope, input) {
  const runtime = getSyncRuntime()
  return createSubmissionProposal(db, scope, input, runtime?.operationOptions ?? OPTIONS)
}

export function wakeProposalSender() {
  appStore.notifyDataChanged()
  getSyncRuntime()?.wake()
}
