import { useRef, useState } from 'react'

import { fieldLabels, commentFields } from './comment-model.js'
import CommentQuickTags from './CommentQuickTags.jsx'
import CommentHistoryOriginal from './CommentHistoryOriginal.jsx'

export default function CommentFields({ person, drafts, disabled, change, capture, save, lock, errors, quickTags, canUndo, canRedo, moveHistory, children, originals }) {
  const [copyFeedback, setCopyFeedback] = useState(null)
  const copyNumber = useRef(0)
  const observation = drafts.observation?.value ?? person.projected.observation ?? ''
  const pending = person.pendingFields
  async function copyComment(value) {
    const attempt = ++copyNumber.current
    let message
    try {
      await navigator.clipboard.writeText(value)
      message = '已複製評語'
    } catch {
      message = '複製失敗，請再試'
    }
    if (attempt === copyNumber.current) setCopyFeedback({ value, message })
  }
  return <div className="ppt-comments__fields">
    {commentFields.map(field => {
      const label = fieldLabels[field]
      const value = drafts[field]?.value ?? person.projected[field] ?? ''
      const locked = field !== 'observation' && Boolean(person.projected[field + '_locked'])
      const lockField = field + '_locked'
      const status = errors[field] ? '' : drafts[field] ? '編輯中' : pending?.has(field) ? '待送' :
        Object.hasOwn(person.confirmed, field) ? '已儲存' : ''
      const lockButton = field !== 'observation' && <button type="button" className="ppt-button"
        data-history-destination={originals?.has(lockField) || undefined}
        aria-label={(locked ? '解除鎖定' : '鎖定') + label} disabled={disabled}
        onClick={() => void lock(field, !locked)}>{locked ? '解除鎖定' : '鎖定'}</button>
      return <div className="ppt-comments__field" key={field}>
        <div className="ppt-comments__field-head">
          <label htmlFor={'ppt-comment-' + field}>{label}</label>
          {status && <span>{status}</span>}
          {field === 'comment' ? <div className="ppt-comments__comment-controls">
            {value !== '' && <button type="button" className="ppt-button" onClick={() => void copyComment(value)}>複製</button>}
            <button type="button" className="ppt-button" disabled={disabled || locked || !canUndo}
              onClick={() => void moveHistory(-1)}>復原</button>
            <button type="button" className="ppt-button" disabled={disabled || locked || !canRedo}
              onClick={() => void moveHistory(1)}>重做</button>
            {lockButton}
          </div> : lockButton}
        </div>
        <textarea id={'ppt-comment-' + field} rows={field === 'motto' ? 1 : 3} disabled={disabled || locked}
          data-history-destination={originals?.has(field) || undefined}
          value={value}
          onFocus={() => capture(field)} onChange={event => change(field, event.target.value)}
          onBlur={() => void save(field)} />
        {originals?.has(field) && <CommentHistoryOriginal originals={originals} field={field} label={label} />}
        {originals?.has(lockField) && <CommentHistoryOriginal originals={originals} field={lockField} />}
        {errors[field] && <div role="alert">{errors[field]}</div>}
        {field === 'comment' && <div role="status" className="ppt-comments__copy-feedback">
          {value !== '' && copyFeedback?.value === value ? copyFeedback.message : null}
        </div>}
        {field === 'observation' && <CommentQuickTags observation={observation} disabled={disabled}
          apply={value => change(field, value)} controls={quickTags} />}
      </div>
    })}
    {person.confirmed.analysis && <dl className="ppt-comments__analysis">
      <dt>分析判定</dt><dd>{person.confirmed.analysis}</dd>
    </dl>}
    {children}
  </div>
}
