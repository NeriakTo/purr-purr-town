import { useEffect, useId, useRef, useState } from 'react'
import { useAppState } from '../app/use-app.js'
import { openVillagerPassport } from '../passport/open-passport.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { openUndoBlocked } from '../undo-blocked/open-undo-blocked.js'
import { correctionRoster, summarizeCorrectionBatch, trackedCorrections } from './correction-model.js'
import { readCorrectionResults } from './correction-results.js'
import { closeCorrectionResult, correctionSendError, sendCorrectionBatch, undoCorrectionResult } from './work-correction.js'
import './correction.css'

function seatOf(person) {
  return String(person.seat).padStart(2, '0')
}

function TrackingGroup({ group, db, scope, chosenIds, setChosenIds }) {
  const groupId = useId()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const writing = useRef(false)
  const chosen = group.entries.filter(entry => !entry.disabled && chosenIds.has(entry.id))
  const commonNote = group.entries.every(entry =>
    entry.note === group.entries[0].note && entry.dueOn === group.entries[0].dueOn)
  const metadata = entry => [entry.dueOn, entry.note].filter(Boolean).join('｜')

  function toggle(id) {
    setChosenIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function submit() {
    if (writing.current || !chosen.length) return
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
          const status = entry.pendingCancel ? '待送' : pressed ? '✓ 已訂正' : '要訂正'
          const detail = commonNote ? '' : metadata(entry)
          const detailId = detail ? `${groupId}-${id}` : undefined
          return (
            <li key={id}>
              <button type="button" className="ppt-button ppt-button--status ppt-correction-select"
                aria-label={`${seatOf(person)} ${person.name} ${status}`} aria-describedby={detailId}
                aria-pressed={pressed} disabled={busy || disabled} onClick={() => toggle(id)}>
                <span className="ppt-correction-seat">{seatOf(person)}</span>
                <span className="ppt-correction-name">{person.name}</span>
                <span className="ppt-correction-status">{status}</span>
                {detail && <span className="ppt-correction-meta" id={detailId}>{detail}</span>}
              </button>
            </li>
          )
        })}
      </ul>
      {failure && <p role="alert" className="ppt-correction-error">{failure}</p>}
      <div className="ppt-correction-actions">
        <button type="button" className="ppt-button ppt-button--primary" disabled={busy || !chosen.length} onClick={submit}>
          {chosen.length ? `送出 ${chosen.length} 人` : '送出'}
        </button>
      </div>
    </div>
  )
}

function correctionConflict(row, batch, peopleByRound, trigger) {
  const person = peopleByRound.get(row.operation.payload.correction_id)
  const current = row.undo.receipt.current
  const blocking = current?.reason === 'open_round_exists'
  const description = blocking ? '另有一輪訂正還沒結束' : '後來被改過，原本的動作是訂正'
  const who = current?.actor?.name
  openUndoBlocked({
    card: blocking ? 'open-round' : 'correction-changed',
    subject: [person?.name, batch.title].filter(Boolean).join('｜'),
    now: description,
    who: typeof who === 'string' ? who : null,
    hiddenPaths: blocking ? ['view-rounds'] : ['return-for-redo', 'cancel-and-record-again'],
    returnFocus: trigger,
  })
}

function CorrectionResult({ batch, db, scope, peopleByRound }) {
  const summary = summarizeCorrectionBatch(batch)
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const resultRef = useRef(null)
  const heading = batch.type === 'correction.require' ? '已記訂正' : '訂正完成'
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
    if (writing.current) return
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
      <div ref={resultRef} className="ppt-correction-result">
        <div className="ppt-correction-result-heading">
          <span aria-hidden="true" className="ppt-correction-result-mark"><LineIcon name="ok" /></span>
          <span><strong id={headingId}>{heading}</strong><small>{batch.title}</small></span>
        </div>
        <div role="status">
          {batch.restored && (summary.restored > 0 || !summary.pending)
            ? `已復原 ${summary.restored} 筆`
            : `已成立 ${summary.committed} 筆`}
        </div>
        {summary.rejected && <p role="alert" className="ppt-correction-error">有訂正未送出。</p>}
        {summary.undoFailed && <p role="alert" className="ppt-correction-error">有訂正未復原。</p>}
        {failure && <p role="alert" className="ppt-correction-error">{failure}</p>}
        {summary.conflicts.map(row => {
          const person = peopleByRound.get(row.operation.payload.correction_id)
          return <button type="button" className="ppt-button ppt-correction-conflict" key={row.operation.op_id}
            onClick={event => correctionConflict(row, batch, peopleByRound, event.currentTarget)}>
            {person && `${seatOf(person)} ${person.name}｜`}這一筆撤不了
          </button>
        })}
        <div className="ppt-correction-actions">
          {summary.restorable && <button type="button" className="ppt-button ppt-button--caution" disabled={busy}
            onClick={() => void act(false)}><LineIcon name="re" />復原</button>}
          <button type="button" className="ppt-button" disabled={busy} onClick={() => void act(true)}>關掉</button>
        </div>
      </div>
      {destinations.length > 0 && <nav className="ppt-correction-actions" aria-labelledby={headingId}>
        {destinations.map(({ id, person }) => <button key={id} type="button" className="ppt-button"
          onClick={event => openVillagerPassport({ studentId: person.id, title: `${person.seat} 號 ${person.name}` },
            event.currentTarget, { correctionId: id })}>{seatOf(person)} {person.name}｜訂正完成</button>)}
      </nav>}
    </>
  )
}

export default function CorrectionTracking({ taskId, rows }) {
  const { db, scope, dataVersion } = useAppState()
  const [batches, setBatches] = useState([])
  const [chosen, setChosen] = useState(new Set())
  const [readError, setReadError] = useState(false)
  useEffect(() => {
    if (!db || !scope) return
    let active = true
    readCorrectionResults(db, scope).then(
      result => { if (active) { setBatches(result); setReadError(false) } },
      () => { if (active) setReadError(true) },
    )
    return () => { active = false }
  }, [db, scope, dataVersion])
  if (!db || !scope || !rows) return null
  const roster = correctionRoster(rows)
  const people = new Map(roster.map(person => [person.id, person]))
  const rounds = rows.filter(row => row.entity === 'correction' && row.value?.task_id === taskId)
  const peopleByRound = new Map(rounds
    .map(row => [row.key.correction_id, people.get(row.value.student_id)]))
  const group = trackedCorrections(rows, roster).find(entry => entry.taskId === taskId)
  const batch = batches.find(entry => !entry.hidden && entry.rows.some(({ operation }) =>
    operation.payload.task_id === taskId || peopleByRound.has(operation.payload.correction_id)))
  const drafting = group?.entries.some(entry => !entry.disabled && chosen.has(entry.id))

  return (
    <section className="ppt-correction-tracking">
      <h3>訂正追蹤</h3>
      {batch && (!drafting || batch.restored) &&
        <CorrectionResult key={batch.id} batch={batch} db={db} scope={scope} peopleByRound={peopleByRound} />}
      {readError && <p role="alert" className="ppt-correction-error">讀不到訂正結果。</p>}
      {group ? <TrackingGroup group={group} db={db} scope={scope} chosenIds={chosen} setChosenIds={setChosen} /> :
        <p className="ppt-correction-empty">目前沒有訂正</p>}
    </section>
  )
}
