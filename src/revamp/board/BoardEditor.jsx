import { useId, useLayoutEffect, useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { useBoardPreview } from './board-preview.js'
import './board-editor.css'

const colors = ['白', '淡藍', '杏', '薄荷', '米', '淺藍']
const rowStatus = {
  adding: '新增待送',
  saving: '儲存待送',
  saved: '已儲存',
  conflict: '沒有存',
}

function isPending(kind) {
  return kind === 'adding' || kind === 'saving'
}

function AnnouncementRow({ note, draft, kind, onChange, actions }) {
  const [expanded, setExpanded] = useState(false)
  const palette = useId()
  const current = draft ?? note
  const pending = isPending(kind)

  function choose(color) {
    onChange({ ...current, color })
    setExpanded(false)
  }

  return (
    <div className="ppt-board-editor__row" data-board-row={note.id} data-dirty={Boolean(draft)}>
      <div className="ppt-board-editor__color">
        <button className="ppt-board-btn" data-board-color={current.color} type="button"
          aria-expanded={expanded} aria-controls={expanded ? palette : undefined} disabled={pending}
          onClick={() => setExpanded(open => !open)}>顏色</button>
      </div>
      <div className="ppt-board-editor__main">
        <textarea aria-label="公告內容" maxLength={500} value={current.text} disabled={pending}
          onChange={event => onChange({ ...current, text: event.target.value })} />
        {kind === 'conflict' && <p className="ppt-board-editor__conflict" role="alert">這一則剛被另一台裝置改過，你的修改沒有存</p>}
        {(draft || rowStatus[kind]) && (
          <p className="ppt-board-editor__status" role="status">{draft ? '還沒儲存' : rowStatus[kind]}</p>
        )}
      </div>
      <div className="ppt-board-editor__buttons">
        <button className="ppt-board-btn ppt-board-btn--primary" type="button" disabled={!draft || !draft.text.trim() || pending}
          onClick={() => actions.save(note.id, draft)}>儲存</button>
        <button className="ppt-board-btn" type="button" disabled={pending} onClick={() => actions.remove(note.id)}>移除</button>
      </div>
      {expanded && (
        <div id={palette} className="ppt-board-editor__palette" role="group" aria-label="顏色">
          {colors.map((name, color) => (
            <button key={name} type="button" className="ppt-board-btn" data-board-color={color}
              aria-pressed={color === current.color} onClick={() => choose(color)}>{name}</button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function BoardEditor({ scope, date, reportDraftCount }) {
  const preview = useBoardPreview(scope, date)
  const [drafts, setDrafts] = useState(() => new Map())
  const [newText, setNewText] = useState('')
  const [dismissed, setDismissed] = useState([])
  const newId = useId()
  const notes = preview?.data.notes ?? []
  const activity = preview?.data.activity ?? []
  const draftCount = notes.filter(note => drafts.has(note.id)).length + Number(newText.length > 0)
  useLayoutEffect(() => { reportDraftCount(draftCount) }, [draftCount, reportDraftCount])

  if (!preview) return null

  function updateDraft(note, draft) {
    setDrafts(current => {
      const next = new Map(current)
      if (!draft || (draft.text === note.text && draft.color === note.color)) next.delete(note.id)
      else next.set(note.id, draft)
      return next
    })
  }

  function add(event) {
    event.preventDefault()
    if (!newText.trim()) return
    preview.actions.addNote(newText)
    setNewText('')
  }

  return (
    <div className="ppt-board-editor">
      {activity.filter(entry => (entry.kind === 'removing' || entry.kind === 'removed') &&
        !dismissed.some(item => item === entry)).map(entry => (
        <div key={entry.id} className="ppt-board-editor__removal">
          <span role="status">{entry.kind === 'removing' ? `移除待送：${entry.text}` : '已移除'}</span>
          <button className="ppt-board-btn" type="button" onClick={() => setDismissed(current => [...current, entry])}>關掉</button>
        </div>
      ))}
      <form className="ppt-board-editor__add" onSubmit={add}>
        <label htmlFor={newId}>新增公告</label>
        <div>
          <textarea id={newId} rows={1} maxLength={500} placeholder="輸入公告內容..." value={newText}
            onChange={event => setNewText(event.target.value)} />
          <button className="ppt-board-btn ppt-board-btn--primary" type="submit" disabled={!newText.trim()}>新增</button>
        </div>
      </form>
      {notes.length ? (
        <>
          <h3>公告 {notes.length} 則</h3>
          {notes.map(note => (
            <AnnouncementRow key={note.id} note={note} draft={drafts.get(note.id)}
              kind={activity.find(entry => entry.id === note.id)?.kind}
              onChange={draft => updateDraft(note, draft)}
              actions={{
                save(id, draft) {
                  preview.actions.saveNote(id, draft)
                  updateDraft(note, null)
                },
                remove(id) {
                  preview.actions.removeNote(id)
                  updateDraft(note, null)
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
        <NestedButton onClick={discard}>捨棄並關閉</NestedButton>
      </NestedActions>
    </>
  )
}
