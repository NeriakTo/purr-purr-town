import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useState } from 'react'
import { saveAssessmentType } from '../ops/comment-assessment.definitions.js'
import { assessmentLabels } from './assessment-editor-fields.js'
import { conflictMessage, fieldLabels, rejectedComment } from './comment-model.js'

export default function CommentConflict({ entry, person, close, retry, discard, readOnly }) {
  const reason = useClassWritePolicy()?.reason
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const assessment = entry.operation.type === saveAssessmentType
  const labels = assessment ? assessmentLabels : fieldLabels
  const fields = Object.keys(entry.operation.payload).filter(field => Object.hasOwn(labels, field) ||
    (!assessment && (field === 'comment_locked' || field === 'motto_locked')))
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
  const canRetry = assessment ? person?.assessment.expect : person?.expect &&
    entry.operation.type !== 'comment.request_generation' && fields.every(field => !person.projected[field + '_locked'])
  const message = assessment && entry.code !== 'STALE_STATE' ? rejectedComment : conflictMessage(entry.code)
  const confirmed = assessment ? person?.assessment.confirmed : person?.confirmed
  return <div className="ppt-comments__conflict">
    <p role="status">{message}</p>
    {fields.map(field => <dl key={field}>
      <dt>{labels[field.replace('_locked', '')]}</dt>
      <dt>目前的內容</dt><dd>{valueOf(confirmed?.[field] ?? entry.current?.value?.[field])}</dd>
      <dt>你的修改</dt><dd>{valueOf(entry.operation.payload[field])}</dd>
    </dl>)}
    {reason && <p role="status">{reason}</p>}
    {failed && <p role="alert">這筆修改沒有存</p>}
    <div className="ppt-comments__actions">
      <button type="button" className="ppt-button" disabled={busy} onClick={() => void apply(discard)}>不改了</button>
      {!readOnly && canRetry && <button type="button" className="ppt-button" disabled={busy || Boolean(reason)} onClick={() => void apply(retry)}>仍要改</button>}
    </div>
  </div>
}
