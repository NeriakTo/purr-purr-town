import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useEffect, useId, useRef, useState } from 'react'
import { useAppState } from '../app/use-app.js'
import { CANCEL_CORRECTION, correctionRoundActions, isOpenCorrection, REDO_CORRECTION, SET_CORRECTION_DUE } from '../ops/correction.definitions.js'
import { openVillagerPassport } from '../passport/open-passport.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { listOperations } from '../storage/queue-storage.js'
import { shownDate } from '../ui/date-text.js'
import { openUndoBlocked } from '../undo-blocked/open-undo-blocked.js'
import { UNDO_BLOCKED_CARDS } from '../undo-blocked/undo-blocked-cards.js'
import { correctionRoster, summarizeCorrectionBatch, trackedCorrections } from './correction-model.js'
import { readCorrectionOperationHistory, readCorrectionResults, redoReceiptMatches } from './correction-results.js'
import {
  closeCorrectionResult, correctionSendError, sendCorrectionBatch, undoCorrectionResult, undoHistoricalRedo,
} from './work-correction.js'
import CorrectionRoundActions from './CorrectionRoundActions.jsx'
import { openCorrectionRoundForm } from './correction-round-dialogs.js'
import './correction.css'

function seatOf(person) {
  return person.seat != null ? String(person.seat).padStart(2, '0') : ''
}

const paddedSeatName = person => person.seat != null ? `${seatOf(person)} ${person.name}` : person.name
const numberedName = person => person.seat != null ? `${person.seat} 號 ${person.name}` : person.name

function TrackingGroup({ group, db, scope, chosenIds, setChosenIds }) {
  const reason = useClassWritePolicy(scope)?.reason
  const groupId = useId()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const writing = useRef(false)
  const chosen = group.entries.filter(entry => !entry.disabled && chosenIds.has(entry.id))
  const commonNote = group.entries.every(entry =>
    entry.note === group.entries[0].note && entry.dueOn === group.entries[0].dueOn)
  const metadata = entry => [entry.dueOn && shownDate(entry.dueOn), entry.note].filter(Boolean).join('｜')

  function toggle(id) {
    setChosenIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function submit() {
    if (reason || writing.current || !chosen.length) return
    writing.current = true
    setBusy(true)
    setFailure(null)
    const items = chosen.map(({ id }) => ({ type: 'correction.confirm', input: { correction_id: id } }))
    try {
      const result = await sendCorrectionBatch(db, scope, items, group.title)
      if (result.kind === 'created') {
        setChosenIds(previous => {
          const next = new Set(previous)
          for (const { id } of chosen) next.delete(id)
          return next
        })
      } else setFailure(correctionSendError(result))
    } finally {
      setBusy(false)
      writing.current = false
    }
  }

  return (
    <div className="ppt-correction-group">
      <header><b>{group.title}</b><small>{group.entries.length} 人</small></header>
      {commonNote && metadata(group.entries[0]) && <p className="ppt-correction-meta">{metadata(group.entries[0])}</p>}
      <ul>
        {group.entries.map(entry => {
          const { id, person, disabled, pending } = entry
          const pressed = pending || (!disabled && chosenIds.has(id))
          const status = entry.pendingCancel || entry.pendingUndo ? '待送' :
            pressed ? '✓ 已訂正' : entry.status === 'returned' ? '待看' : '要訂正'
          const detail = commonNote ? '' : metadata(entry)
          const detailId = detail ? `${groupId}-${id}` : undefined
          return (
            <li key={id} className="ppt-correction-round" data-tracking-round={id} tabIndex={-1}>
              <button type="button" className="ppt-button ppt-button--status ppt-correction-select"
                aria-label={`${paddedSeatName(person)} ${status}`} aria-describedby={detailId}
                aria-pressed={pressed} disabled={Boolean(reason) || busy || disabled} onClick={() => toggle(id)}>
                <span className="ppt-correction-seat">{seatOf(person)}</span>
                <span className="ppt-correction-name">{person.name} <small>第 {entry.round} 輪</small></span>
                <span className="ppt-correction-status">{status}</span>
                {detail && <span className="ppt-correction-meta" id={detailId}>{detail}</span>}
              </button>
              <CorrectionRoundActions entry={entry} title={group.title} db={db} scope={scope} />
            </li>
          )
        })}
      </ul>
      {failure && <p role="alert" className="ppt-correction-error">{failure}</p>}
      <div className="ppt-correction-actions">
        <button type="button" className="ppt-button ppt-button--primary" disabled={Boolean(reason) || busy || !chosen.length} onClick={submit}>
          {chosen.length ? `送出 ${chosen.length} 人` : '送出'}
        </button>
      </div>
    </div>
  )
}

function correctionConflict(row, batch, peopleByRound, trigger, group, db, scope) {
  const person = peopleByRound.get(row.operation.payload.correction_id)
  const current = row.undo.receipt.current
  const blocking = current?.reason === 'open_round_exists'
  const description = blocking ? '另有一輪訂正還沒結束' : '後來被改過，原本的動作是訂正'
  const who = current?.actor?.name
  if (batch.type === REDO_CORRECTION && group) {
    const entries = [...group.entries, ...group.ended].filter(entry => entry.person.id === person?.id)
    const stuck = entries.find(entry => entry.id === current?.correction_id && isOpenCorrection(entry.status))
    const targets = blocking ? { 'view-rounds': stuck } : {
      'return-for-redo': entries.find(entry => entry.actions.includes(REDO_CORRECTION)),
      'cancel-and-record-again': entries.find(entry => entry.actions.includes(CANCEL_CORRECTION)),
    }
    const card = blocking ? 'open-round' : 'correction-changed'
    const paths = UNDO_BLOCKED_CARDS.find(item => item.key === card).paths
      .filter(path => path.closesOnly || targets[path.pathKey])
    openUndoBlocked({
      card, subject: [person?.name, batch.title].filter(Boolean).join('｜'), now: description,
      who: [who, Number.isFinite(Date.parse(current?.committed_at)) &&
        new Date(current.committed_at).toLocaleString('zh-TW')].filter(Boolean).join(' ') || null,
      paths, note: Object.values(targets).some(Boolean) ? undefined : '目前不能回復', returnFocus: trigger,
      onPath(path, { close }) {
        const entry = targets[path]
        const parent = trigger.closest('.ppt-correction-tracking')
        if (!entry || !parent?.isConnected) return
        const element = parent.querySelector(`[data-tracking-round="${CSS.escape(entry.id)}"]`)
        if (!element) return
        close()
        if (path === 'view-rounds') requestAnimationFrame(() => element.focus())
        else openCorrectionRoundForm({ entry, title: batch.title, db, scope, opener: element,
          action: path === 'return-for-redo' ? REDO_CORRECTION : CANCEL_CORRECTION })
      },
    })
    return
  }
  openUndoBlocked({
    card: blocking ? 'open-round' : 'correction-changed',
    subject: [person?.name, batch.title].filter(Boolean).join('｜'),
    now: description,
    who: typeof who === 'string' ? who : null,
    hiddenPaths: blocking ? ['view-rounds'] : ['return-for-redo', 'cancel-and-record-again'],
    returnFocus: trigger,
  })
}

function EndedRounds({ group, batch, batches, db, scope, operations, queue, eligibleIds }) {
  const reason = useClassWritePolicy(scope)?.reason
  const [error, setError] = useState(null)
  const writing = useRef(false)
  const local = new Map(batches.filter(item => {
    const row = item.rows[0]
    return item.type === REDO_CORRECTION && redoReceiptMatches(row.original.receipt, row.operation)
  }).reverse()
    .map(item => [item.rows[0].operation.payload.correction_id, item]))
  const undone = new Set([...operations, ...queue].filter(op => op.type === 'op.undo').map(op => op.payload.target_op_id))
  const remote = new Map(operations.filter(op => op.type === REDO_CORRECTION && !undone.has(op.op_id))
    .sort((a, b) => a.class_seq - b.class_seq).map(op => [op.payload.correction_id, op]))
  const labels = { confirmed: '訂正完成', redo: '已退回', cancelled: '已取消', returned: '待看' }
  async function restore(entry, evidence) {
    if (reason || writing.current) return
    writing.current = true
    setError(null)
    try {
      if (await undoHistoricalRedo(db, scope, evidence, group.title) === 'failed') {
        setError(entry.id)
      }
    } catch {
      setError(entry.id)
    } finally {
      writing.current = false
    }
  }
  return <div className="ppt-correction-history">
    {!eligibleIds && <h4>已結束</h4>}
    {group.ended.filter(entry => !eligibleIds || eligibleIds.has(entry.id)).map(entry => {
      const original = local.get(entry.id)
      const item = original?.rows[0]
      const remoteOperation = remote.get(entry.id)
      const useLocal = item && (!remoteOperation || remoteOperation.class_seq <= item.original.receipt.class_seq)
      const evidence = entry.status === 'redo' && !entry.pendingAction && (useLocal
        ? original.id !== batch?.id && !undone.has(item.operation.op_id) && !['pending', 'committed'].includes(item.undo?.kind) &&
          { local: true, operation: item.operation }
        : remoteOperation && { operation: remoteOperation })
      const name = numberedName(entry.person)
      return <article className="ppt-correction-round ppt-correction-ended" key={entry.id}
        data-tracking-round={entry.id} tabIndex={-1}>
        <div>
          {eligibleIds && <strong>{group.title}</strong>}
          {entry.status === 'confirmed' && eligibleIds || ['redo', 'cancelled'].includes(entry.status) ?
            <button type="button" className="ppt-button" onClick={event => openVillagerPassport(
              { studentId: entry.person.id, title: name }, event.currentTarget, { correctionId: entry.id },
            )}>{name}</button> : <span>{paddedSeatName(entry.person)}</span>}
          <span>第 {entry.round} 輪</span>
          <span>{labels[entry.status]}</span>
          {entry.dueOn && <span>{shownDate(entry.dueOn)}</span>}
        </div>
        <CorrectionRoundActions entry={entry} title={group.title} db={db} scope={scope} />
        {evidence && <button className="ppt-button" type="button" disabled={Boolean(reason)} onClick={() => void restore(entry, evidence)}>
          復原退回重訂
        </button>}
        {error === entry.id && <p role="alert">復原失敗，請再試一次。</p>}
      </article>
    })}
  </div>
}

function CorrectionResult({ batch, db, scope, peopleByRound, group }) {
  const reason = useClassWritePolicy(scope)?.reason
  const summary = summarizeCorrectionBatch(batch)
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const resultRef = useRef(null)
  const roundAction = correctionRoundActions[batch.type]
  const heading = roundAction ?? (batch.type === 'correction.require' ? '已標記要訂正' :
    batch.type === 'correction.cancel' ? '已取消這一輪。' : '訂正完成')
  const headingId = useId()
  useEffect(() => {
    const result = resultRef.current
    if (result?.getClientRects().length) result.scrollIntoView({ block: 'nearest' })
  }, [])
  const destinations = batch.type === 'correction.confirm' ? batch.rows.flatMap(row => {
    const id = row.operation.payload.correction_id
    const person = peopleByRound.get(id)
    if (!person || row.original.kind !== 'committed' || row.original.receipt?.result?.noop !== false ||
        row.undo?.kind === 'committed' || row.undo?.kind === 'pending' || row.abandonRequested) return []
    return [{ id, person }]
  }) : []

  async function act(close) {
    if (writing.current || (!close && reason && !summary.pending)) return
    writing.current = true
    setBusy(true)
    setFailure(null)
    try {
      if (close) await closeCorrectionResult(db, scope, batch.id)
      else if (await undoCorrectionResult(db, scope, batch.id) === 'failed') {
        setFailure('復原失敗，請再試一次。')
      }
    } catch {
      setFailure(close ? '關掉失敗，請再試一次。' : '復原失敗，請再試一次。')
    } finally {
      setBusy(false)
      writing.current = false
    }
  }

  return (
    <>
      <div ref={resultRef} tabIndex={-1} className="ppt-correction-result">
        <div className="ppt-correction-result-heading">
          <span aria-hidden="true" className="ppt-correction-result-mark"><LineIcon name="ok" /></span>
          <span><strong id={headingId}>{heading}</strong><small>{batch.title}</small></span>
        </div>
        <div role="status">
          {roundAction && summary.pending ? roundAction + '待送' : batch.restored && (summary.restored > 0 || !summary.pending)
            ? `已復原 ${summary.restored} 筆`
            : `已成立 ${summary.committed} 筆`}
        </div>
        {summary.rejected && <p role="alert" className="ppt-correction-error">
          {roundAction ? '需要處理' : '有訂正未送出。'}
          {roundAction && batch.rows.some(row => row.original.receipt?.code === 'STALE_STATE') && ' 訂正狀態已更新。'}
        </p>}
        {summary.undoFailed && <p role="alert" className="ppt-correction-error">有訂正未復原。</p>}
        {failure && <p role="alert" className="ppt-correction-error">{failure}</p>}
        {summary.conflicts.map(row => {
          const person = peopleByRound.get(row.operation.payload.correction_id)
          return <button type="button" className="ppt-button ppt-correction-conflict" key={row.operation.op_id}
            onClick={event => correctionConflict(row, batch, peopleByRound, event.currentTarget, group, db, scope)}>
            {person && `${paddedSeatName(person)}｜`}這一筆撤不了
          </button>
        })}
        <div className="ppt-correction-actions">
          {batch.type !== SET_CORRECTION_DUE && summary.restorable && <button type="button"
            className="ppt-button ppt-button--caution" disabled={busy || Boolean(reason && !summary.pending)}
            onClick={() => void act(false)}><LineIcon name="re" />
            {batch.type === REDO_CORRECTION ? '復原退回重訂' : '復原'}
          </button>}
          <button type="button" className="ppt-button" disabled={busy} onClick={() => void act(true)}>關掉</button>
        </div>
      </div>
      {destinations.length > 0 && <nav className="ppt-correction-actions" aria-labelledby={headingId}>
        {destinations.map(({ id, person }) => <button key={id} type="button" className="ppt-button"
          onClick={event => openVillagerPassport({ studentId: person.id, title: numberedName(person) },
            event.currentTarget, { correctionId: id })}>{paddedSeatName(person)}｜訂正完成</button>)}
      </nav>}
    </>
  )
}

export default function CorrectionTracking({ taskId, rows, hideEnded = false, endedIds }) {
  const { db, scope, dataVersion } = useAppState()
  const reason = useClassWritePolicy(scope)?.reason
  const [snapshot, setSnapshot] = useState(null)
  const [chosen, setChosen] = useState(new Set())
  useEffect(() => {
    if (!db || !scope) return
    let active = true
    Promise.all([readCorrectionResults(db, scope), listOperations(db, scope),
      readCorrectionOperationHistory(db, scope)]).then(
      ([batches, queue, operations]) => { if (active) setSnapshot({ db, scope, batches, queue, operations }) },
      () => { if (active) setSnapshot({ db, scope, readError: true }) },
    )
    return () => { active = false }
  }, [db, scope, dataVersion])
  if (!db || !scope || !rows) return null
  const { batches = [], queue = [], operations = [], readError } = snapshot?.db === db && snapshot.scope === scope ? snapshot : {}
  const roster = correctionRoster(rows)
  const people = new Map(roster.map(person => [person.id, person]))
  const rounds = rows.filter(row => row.entity === 'correction' && row.value?.task_id === taskId)
  const peopleByRound = new Map(rounds
    .map(row => [row.key.correction_id, people.get(row.value.student_id)]))
  const originals = [...operations, ...batches.flatMap(entry => entry.rows.map(row => row.operation))]
  const found = trackedCorrections(rows, roster, queue, { includeInactive: Boolean(endedIds), operations: originals })
    .find(entry => entry.taskId === taskId)
  const group = found && endedIds ? {
    ...found, ended: [...found.ended, ...found.entries.filter(entry => endedIds.has(entry.id))]
      .map(entry => entry.status === 'returned' ? { ...entry, actions: [] } : entry),
  } : found
  const batch = batches.find(entry => !entry.hidden && entry.rows.some(({ operation }) =>
    operation.payload.task_id === taskId || peopleByRound.has(operation.payload.correction_id)))
  const drafting = group?.entries.some(entry => !entry.disabled && chosen.has(entry.id))

  return (
    <section className="ppt-correction-tracking">
      {reason && <p role="status">{reason}</p>}
      <h3 tabIndex={-1}>訂正追蹤</h3>
      {batch && (!drafting || batch.restored || Object.hasOwn(correctionRoundActions, batch.type)) &&
        <CorrectionResult key={batch.id} batch={batch} db={db} scope={scope} peopleByRound={peopleByRound} group={group} />}
      {readError && <p role="alert" className="ppt-correction-error">讀不到訂正結果。</p>}
      {!endedIds && (group?.entries.length ?
        <TrackingGroup group={group} db={db} scope={scope} chosenIds={chosen} setChosenIds={setChosen} /> :
        <p className="ppt-correction-empty">目前沒有訂正</p>)}
      {!hideEnded && group?.ended.length > 0 &&
        <EndedRounds {...{ group, batch, batches, db, scope, operations, queue }} eligibleIds={endedIds} />}
    </section>
  )
}
