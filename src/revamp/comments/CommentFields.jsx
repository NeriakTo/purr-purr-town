import { useState } from 'react'
import { DEFAULT_COMMENT_TAGS, COMMENT_SUBJECTS } from '../../utils/constants.js'

import { fieldLabels, commentFields } from './comment-model.js'

export default function CommentFields({ person, drafts, disabled, change, capture, save, lock, errors, children }) {
  const [subject, setSubject] = useState(COMMENT_SUBJECTS[0])
  const observation = drafts.observation?.value ?? person.projected.observation ?? ''
  const pending = person.pendingFields
  return <div className="ppt-comments__fields">
    {commentFields.map(field => {
      const label = fieldLabels[field]
      const locked = field !== 'observation' && Boolean(person.projected[field + '_locked'])
      const status = errors[field] ? '' : drafts[field] ? '編輯中' : pending?.has(field) ? '待送' :
        Object.hasOwn(person.confirmed, field) ? '已儲存' : ''
      return <div className="ppt-comments__field" key={field}>
        <div className="ppt-comments__field-head">
          <label htmlFor={'ppt-comment-' + field}>{label}</label>
          {status && <span>{status}</span>}
          {field !== 'observation' && <button type="button" className="ppt-button"
            aria-label={(locked ? '解除鎖定' : '鎖定') + label} disabled={disabled}
            onClick={() => void lock(field, !locked)}>{locked ? '解除鎖定' : '鎖定'}</button>}
        </div>
        <textarea id={'ppt-comment-' + field} rows={field === 'motto' ? 1 : 3} disabled={disabled || locked}
          value={drafts[field]?.value ?? person.projected[field] ?? ''}
          onFocus={() => capture(field)} onChange={event => change(field, event.target.value)}
          onBlur={() => void save(field)} />
        {errors[field] && <div role="alert">{errors[field]}</div>}
        {field === 'observation' && <div className="ppt-comments__tags">
          <label>科目<select value={subject} onChange={event => setSubject(event.target.value)}>
            {COMMENT_SUBJECTS.map(option => <option key={option}>{option}</option>)}
          </select></label>
          <div className="ppt-comments__chips">
            {DEFAULT_COMMENT_TAGS[subject].map(tag => <button className="ppt-button" type="button" key={tag} disabled={disabled}
              onClick={() => change(field, observation.trim() ? observation + '、' + tag : tag)}>{tag}</button>)}
          </div>
        </div>}
      </div>
    })}
    {person.confirmed.analysis && <dl className="ppt-comments__analysis">
      <dt>分析判定</dt><dd>{person.confirmed.analysis}</dd>
    </dl>}
    {children}
  </div>
}
