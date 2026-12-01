import { useState } from 'react'
import { conflictMessage, fieldLabels } from './comment-model.js'

export default function CommentConflict({ entry, person, close, retry, discard }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const fields = Object.keys(entry.operation.payload).filter(field => Object.hasOwn(fieldLabels, field) ||
    field === 'comment_locked' || field === 'motto_locked')
  const apply = async action => {
    if (busy) return
    setBusy(true)
    if (await action()) close()
    else {
      setBusy(false)
      setFailed(true)
    }
  }
  const valueOf = value => typeof value === 'boolean' ? value ? '已鎖定' : '解除鎖定' : value ?? ''
  const canRetry = person?.expect && entry.operation.type !== 'comment.request_generation' &&
    fields.every(field => !person.projected[field + '_locked'])
  return <div className="ppt-comments__conflict">
    <p role="status">{conflictMessage(entry.code)}</p>
    {fields.map(field => <dl key={field}>
      <dt>{fieldLabels[field.replace('_locked', '')]}</dt>
      <dt>目前的內容</dt><dd>{valueOf(person?.confirmed[field] ?? entry.current?.value?.[field])}</dd>
      <dt>你的修改</dt><dd>{valueOf(entry.operation.payload[field])}</dd>
    </dl>)}
    {failed && <p role="alert">這筆修改沒有存</p>}
    <div className="ppt-comments__actions">
      <button type="button" className="ppt-button" disabled={busy} onClick={() => void apply(discard)}>不改了</button>
      {canRetry && <button type="button" className="ppt-button" disabled={busy} onClick={() => void apply(retry)}>仍要改</button>}
    </div>
  </div>
}
