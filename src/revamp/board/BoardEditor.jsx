import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { ANNOUNCEMENT_COLORS, ANNOUNCEMENT_COLOR_NAMES } from './board-announcement.js'
import { useBoardData } from './board-data.js'
import { useBoardPreview } from './board-preview.js'
import { RemovedAnnouncement } from './RemovedAnnouncement.jsx'
import './board-editor.css'

const rowStatus = {
  adding: '新增待送',
  saving: '儲存待送',
  saved: '已儲存',
  conflict: '沒有存',
  saveRejected: '公告沒有存',
  removeRejected: '公告沒有移除',
}

function isPending(kind) {
  return kind === 'adding' || kind === 'saving'
}

function AnnouncementRow({ note, draft, kind, onChange, actions, canEdit, destination, originalText }) {
  const [expanded, setExpanded] = useState(false)
  const palette = useId()
  const current = draft ?? note
  const pending = isPending(kind)
  const row = useRef(null)
  const text = useRef(null)
  useLayoutEffect(() => {
    if (!destination) return
    const frame = requestAnimationFrame(() => {
      const target = text.current?.disabled ? row.current : text.current
      target?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [destination])
  useLayoutEffect(() => {
    if (destination && !pending && canEdit && document.activeElement === row.current) text.current.focus()
  }, [destination, pending, canEdit])

  function choose(color) {
    onChange({ ...current, color, rawColor: ANNOUNCEMENT_COLORS[color] })
    setExpanded(false)
  }

  return (
    <div className="ppt-board-editor__row" data-board-row={note.id} data-dirty={Boolean(draft)} ref={row}
      data-history-destination={destination || undefined} tabIndex={destination ? -1 : undefined}>
      <div className="ppt-board-editor__color">
        <button className="ppt-button ppt-board-btn" data-board-color={current.color} type="button"
          aria-expanded={expanded} aria-controls={expanded ? palette : undefined} disabled={pending || !canEdit}
          onClick={() => setExpanded(open => !open)}>顏色</button>
      </div>
      <div className="ppt-board-editor__main">
        <textarea aria-label="公告內容" maxLength={500} value={current.text} disabled={pending || !canEdit} ref={text}
          onChange={event => onChange({ ...current, text: event.target.value })} />
        {kind === 'conflict' && <p className="ppt-board-editor__conflict" role="alert">這一則剛被另一台裝置改過，你的修改沒有存</p>}
        {rowStatus[kind] && (pending || kind.endsWith('Rejected') || !draft) && (
          <p className="ppt-board-editor__status" role="status">{rowStatus[kind]}</p>
        )}
        {draft && <p className="ppt-board-editor__status" role="status">還沒儲存</p>}
      </div>
      <div className="ppt-board-editor__buttons">
        <button className="ppt-button ppt-board-btn ppt-button--primary" type="button" disabled={!draft || !draft.text.trim() || pending || !canEdit}
          onClick={() => actions.save(note.id, draft)}>儲存</button>
        <button className="ppt-button ppt-button--caution ppt-board-btn" type="button" disabled={pending || !canEdit} onClick={() => actions.remove(note.id, note.rev)}>移除</button>
      </div>
      {expanded && (
        <div id={palette} className="ppt-board-editor__palette" role="group" aria-label="顏色">
          {ANNOUNCEMENT_COLOR_NAMES.map((name, color) => (
            <button key={name} type="button" className="ppt-button ppt-board-btn" data-board-color={color}
              aria-pressed={color === current.color} disabled={pending || !canEdit} onClick={() => choose(color)}>{name}</button>
          ))}
        </div>
      )}
      {destination && originalText && <p className="ppt-history-original ppt-board-editor__original">{originalText}</p>}
    </div>
  )
}

export default function BoardEditor({ scope, date, reportDraftCount, announcementId, originalText, removedTitle }) {
  const reason = useClassWritePolicy(scope)?.reason
  const preview = useBoardPreview(scope, date)
  const live = useBoardData(scope, date)
  const model = preview ?? live
  const [drafts, setDrafts] = useState(() => new Map())
  const [newText, setNewText] = useState('')
  const [dismissed, setDismissed] = useState([])
  const newId = useId()
  const notes = model?.data.notes ?? []
  const activity = model?.data.activity ?? []
  const removed = removedTitle && model?.data.removedAnnouncements?.get(announcementId)
  const draftCount = drafts.size + Number(newText.length > 0)
  useLayoutEffect(() => { reportDraftCount(draftCount) }, [draftCount, reportDraftCount])

  if (!model) return null

  function updateDraft(note, draft) {
    setDrafts(current => {
      const next = new Map(current)
      if (!draft || (draft.rev === note.rev && draft.text === note.text &&
          draft.color === note.color && draft.rawColor === note.rawColor)) next.delete(note.id)
      else next.set(note.id, draft)
      return next
    })
  }

  async function add(event) {
    event.preventDefault()
    if (reason || !newText.trim()) return
    if ((await model.actions.addNote(newText))?.kind === 'created') {
      setNewText(current => current === newText ? '' : current)
    }
  }

  return (
    <div className="ppt-board-editor">
      {removed && <RemovedAnnouncement row={removed} title={removedTitle} canEdit={!reason}
        kind={activity.findLast(entry => entry.id === announcementId)?.kind} saveNote={model.actions.saveNote} />}
      {activity.filter(entry => (entry.kind === 'removing' || entry.kind === 'removed') &&
        !dismissed.includes(entry.opId ? entry.opId + entry.kind : entry)).map(entry => (
        <div key={entry.id} className="ppt-board-editor__removal">
          <span role="status">{entry.kind === 'removing' ? `移除待送：${entry.text}` : '已移除'}</span>
          <button className="ppt-button ppt-board-btn" type="button"
            onClick={() => setDismissed(current => [...current, entry.opId ? entry.opId + entry.kind : entry])}>關掉</button>
        </div>
      ))}
      {reason && <p role="status">{reason}</p>}
      <form className="ppt-board-editor__add" onSubmit={add}>
        <label htmlFor={newId}>新增公告</label>
        <div>
          <textarea id={newId} disabled={Boolean(reason)} rows={1} maxLength={500} value={newText}
            onChange={event => setNewText(event.target.value)} />
          <button className="ppt-button ppt-board-btn ppt-button--primary" type="submit" disabled={Boolean(reason) || !newText.trim()}>新增</button>
        </div>
        {activity.some(entry => entry.kind === 'addRejected' && (!removed || entry.id !== announcementId)) &&
          <p role="alert">公告沒有存</p>}
      </form>
      {notes.length ? (
        <>
          <h3>公告 {notes.length} 則</h3>
          {notes.map(note => (
            <AnnouncementRow key={note.id} note={note} draft={drafts.get(note.id)}
              destination={note.id === announcementId} originalText={originalText}
              canEdit={!reason && (Boolean(preview) || Number.isSafeInteger(note.rev))}
              kind={activity.findLast(entry => entry.id === note.id)?.kind}
              onChange={draft => updateDraft(note, draft)}
              actions={{
                async save(id, draft) {
                  if ((await model.actions.saveNote(id, draft))?.kind === 'created') {
                    setDrafts(current => {
                      if (current.get(id) !== draft) return current
                      const next = new Map(current)
                      next.delete(id)
                      return next
                    })
                  }
                },
                async remove(id, rev) {
                  if ((await model.actions.removeNote(id, rev))?.kind === 'created') updateDraft(note, null)
                },
              }} />
          ))}
        </>
      ) : <p className="ppt-board__empty">目前沒有公告</p>}
    </div>
  )
}

export function BoardDiscard({ count, returnToEditor, discard }) {
  return (
    <>
      <div>關掉的話，這 {count} 則改的字不會留</div>
      <NestedActions>
        <NestedButton primary onClick={returnToEditor}>返回編輯</NestedButton>
        <NestedButton className="ppt-button--danger" onClick={discard}>捨棄並關閉</NestedButton>
      </NestedActions>
    </>
  )
}
