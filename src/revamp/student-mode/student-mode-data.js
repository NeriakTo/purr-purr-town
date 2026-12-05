import { classWritePolicy } from '../data/class-write-policy.js'
import { useEffect, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { projectRows, withLocalClassCreation } from '../data/predicted-data.js'
import { createSubmissionStatus, projectors } from '../ops/index.js'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { listReadOperationsInTransaction } from '../read/read-queries.js'
import { withTaskAssignments } from '../read/task-assignments.js'
import { getLocalSessionState } from '../session/session.js'
import { summarizeSync } from '../status/sync-summary.js'
import {
  getClassStateInTransaction, getDeviceSettingInTransaction, getLocalLoginInTransaction, listNeedsAttentionInTransaction,
  listOperationsInTransaction, resolveExpectInTransaction, runStorageTransaction, saveDeviceSettingInTransaction,
} from '../storage/queue-storage.js'
import {
  canRecord, cardIndex, cardState, memberGroups, pairKey, sameCardVersion, sameScope, SUBMISSION_TYPE, todayTasks,
} from './student-mode-model.js'
import { modeKey, studentClassAvailable } from './student-mode-session.js'

const ENTITIES = ['class', 'task', 'student', 'group', 'submission']
const STORES = ['confirmedRows', 'queuedOps', 'needsAttention', 'classState', 'localLogin', 'deviceSettings', 'readOperations']
const PROJECTORS = Object.fromEntries([
  SUBMISSION_TYPE, 'class.create', 'class.update_info',
  'task.create', 'task.update', 'task.void', 'task.restore',
].map(type => [type, projectors[type]]))
const OPTIONS = { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() }

async function readInTransaction(tx, scope, modeId) {
  const [confirmedByEntity, queue, attention, state, login, operations] = await Promise.all([
    Promise.all(ENTITIES.map(entity => listConfirmedRowsByEntityInTransaction(tx, scope, entity))),
    listOperationsInTransaction(tx, scope),
    listNeedsAttentionInTransaction(tx, scope),
    getClassStateInTransaction(tx, scope),
    getLocalLoginInTransaction(tx),
    listReadOperationsInTransaction(tx, scope),
  ])
  const mode = await getDeviceSettingInTransaction(tx, modeKey)
  if (!mode || mode.id !== modeId || mode.status !== 'active' || !sameScope(mode, scope) || login?.accountId !== scope.accountId) {
    return null
  }
  const owned = new Set(mode.submissionOperations)
  const confirmed = confirmedByEntity.flat()
  const submissions = new Map(confirmed.filter(row => row.entity === 'submission')
    .map(row => [pairKey(row.key), { rev: row.rev, opId: row.last_op_id }]))
  const applicable = queue.filter(op => {
    if (op.type !== SUBMISSION_TYPE) return true
    const target = pairKey(op.payload)
    const basis = submissions.get(target)
    const matches = op.expect?.after_op ? op.expect.after_op === basis?.opId : op.expect?.rev === (basis?.rev ?? 0)
    if (!matches) return false
    submissions.set(target, { opId: op.op_id })
    return true
  })
  const policy = classWritePolicy(state, confirmed.find(row => row.entity === 'class'), queue)
  const projected = withLocalClassCreation(applicable, state)
  const { rows } = projectRows(confirmed, projected, PROJECTORS)
  return {
    rows: withTaskAssignments(rows, confirmed, applicable, operations, state), owned, mode, state, policy, login, bases: mode.submissionBases,
    queue: queue.filter(op => op.type === SUBMISSION_TYPE && owned.has(op.op_id)),
    attention: attention.filter(record => record.operation?.type === SUBMISSION_TYPE && owned.has(record.op_id)),
  }
}

function readStudentMode(db, scope, modeId) {
  return runStorageTransaction(db, STORES, 'readonly', tx => readInTransaction(tx, scope, modeId))
}

export function useStudentModeData(scope) {
  const { db, scope: currentScope, dataVersion, syncInputs } = useAppState()
  const [snapshot, setSnapshot] = useState(null)
  const [attempt, setAttempt] = useState(0)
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
    let latestRead = 0
    const source = { db, scope: active, modeId: scope.id, attempt }
    function refresh() {
      const read = ++latestRead
      readStudentMode(db, active, scope.id).then(
        value => {
          if (read === latestRead) {
            setSnapshot({ ...source, status: 'success', value: value && { ...value, readEpoch, now: Date.now() } })
          }
        },
        error => {
          if (read !== latestRead) return
          console.error('讀取學生點收資料失敗', error)
          setSnapshot({ ...source, status: 'error', value: null })
        },
      )
    }
    function onVisible() {
      if (!document.hidden) refresh()
    }
    refresh()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      latestRead++
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [active, attempt, dataVersion, db, minute, readEpoch, scope.id, settlements])

  const current = snapshot?.db === db && snapshot?.scope === active && snapshot?.modeId === scope.id &&
    snapshot.attempt === attempt ? snapshot : null
  const data = current?.value ?? null
  const summary = data ? summarizeSync({
    operations: data.queue, needsAttention: data.attention,
    ...syncInputs, now: data.now, sessionState: getLocalSessionState(data.login, data.now),
  }) : null
  return { active, db, data, summary, status: current?.status ?? 'loading', retry: () => setAttempt(value => value + 1) }
}

export function saveStudentStatus(db, scope, input, { modeId, date, team, shown, viewIsCurrent, seen, latest }) {
  const runtime = getSyncRuntime()
  let mode
  let firstRev
  return createSubmissionStatus(db, scope, input, {
    ...(runtime?.operationOptions ?? OPTIONS),
    extraStores: ['deviceSettings', 'needsAttention', 'readOperations'],
    async checkCreateInTransaction(tx, scope, payload) {
      const fresh = await readInTransaction(tx, scope, modeId)
      const current = appStore.getState()
      if (fresh?.policy.code) return { kind: 'storage_error', code: fresh.policy.code }
      if (!fresh || !studentClassAvailable(fresh.state) || current.db !== db || !sameScope(scope, current.scope) || !viewIsCurrent() ||
          machineDate(formatDeviceDate(new Date())) !== date || !todayTasks(fresh.rows, date).some(task => task.id === payload.task_id)) {
        return { kind: 'stale' }
      }
      const groups = memberGroups(fresh.rows)
      const relevant = team === null ? [...groups.teams, groups.ungrouped] : groups.teams.filter(group => group.id === team)
      if (!relevant.some(group => group.members.some(member => member.id === payload.student_id))) return { kind: 'stale' }

      const target = pairKey(payload)
      if (fresh.attention.some(record => !seen?.has(record.op_id) && pairKey(record.operation.payload) === target &&
          record.operation.client_seq >= (latest ?? 0))) return { kind: 'stale' }

      const index = cardIndex(fresh.rows, fresh.owned, payload.task_id, fresh.bases)
      const card = cardState(index, payload.student_id)
      const key = { task_id: payload.task_id, student_id: payload.student_id }
      const resolved = await resolveExpectInTransaction(tx, scope, { entity: 'submission', key })
      if (!sameCardVersion(shown, card) || !canRecord(card, payload.status) ||
          (card.pendingOp ? resolved.after_op !== card.pendingOp : resolved.rev !== card.rev) || !viewIsCurrent()) {
        return { kind: 'stale' }
      }
      mode = fresh.mode
      firstRev = fresh.bases?.[target] ?? card.rev
    },
    afterCreateInTransaction(tx, scope, [operation]) {
      return saveDeviceSettingInTransaction(tx, modeKey, {
        ...mode, submissionOperations: [...(mode.submissionOperations ?? []), operation.op_id],
        submissionBases: { ...mode.submissionBases, [pairKey(operation.payload)]: firstRev },
      })
    },
  })
}

export function wakeStudentSender() {
  appStore.notifyDataChanged()
  getSyncRuntime()?.wake()
}
