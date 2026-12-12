import { useId, useLayoutEffect, useRef } from 'react'
import { compareAttentionOrder } from '../attention/groups.js'
import { behaviorGroups, behaviorRatings } from './comment-assessment-fields.js'
import { assessmentLabels, assessmentPanels, defaultRating } from './assessment-editor-fields.js'
import CommentHistoryOriginal from './CommentHistoryOriginal.jsx'
import { localAssessmentIssues } from './assessment-stale.js'

export default function CommentAssessment({ kind, assessment, editor, notCreated, attention, openIssue, originals }) {
  const id = useId()
  const disabled = notCreated || !assessment.expect
  const issueButton = useRef(null)
  const localIssues = localAssessmentIssues(kind, editor.drafts)
  const localField = localIssues[0]?.localField
  useLayoutEffect(() => {
    if (localField) issueButton.current?.focus()
  }, [localField, localIssues.length])
  const firstIssue = localIssues[0] ?? attention.reduce((first, entry) =>
    compareAttentionOrder(entry, first) < 0 ? entry : first, attention[0])
  const value = key => editor.drafts[key]?.value ?? assessment.projected[key]
  const textField = (key, label) => <div key={key} className="ppt-comments__assessment-text">
    <label htmlFor={id + key}>{label}</label>
    <textarea id={id + key} aria-label={assessmentLabels[key]} rows={2} value={value(key)} disabled={disabled}
      data-history-destination={originals?.has(key) || undefined}
      onFocus={event => editor.capture(key, event.currentTarget)}
      onChange={event => editor.change(key, event.currentTarget)}
      onBlur={event => editor.blur(key, event.relatedTarget)} />
    {originals?.has(key) && <CommentHistoryOriginal originals={originals} field={key} />}
  </div>

  return <div className="ppt-comments__assessment">
    {kind === 'behavior' && <button type="button" className="ppt-button ppt-comments__preset" disabled={disabled}
      onClick={() => void editor.preset()}>一鍵預設（{defaultRating}）</button>}
    {firstIssue && <button className="ppt-button ppt-comments__issue" ref={issueButton}
      type="button" onClick={event => openIssue(firstIssue, event.currentTarget)}>要處理 {attention.length + localIssues.length}</button>}
    {!notCreated && !assessment.expect && <p role="status">評量資料目前無法編輯</p>}
    {editor.error && <p role="alert">沒有存進這台裝置</p>}
    {kind === 'behavior' ? behaviorGroups.map(({ label, items, suggestionKey }) =>
      <fieldset key={suggestionKey} className="ppt-comments__behavior">
        <legend>【{label}】</legend>
        {items.map(({ key, label: question }) => <div key={key} className="ppt-comments__rating">
          <label htmlFor={id + key}>{question}</label>
          <select id={id + key} value={value(key)} disabled={disabled}
            data-history-destination={originals?.has(key) || undefined}
            onFocus={event => editor.capture(key, event.currentTarget)}
            onBlur={event => editor.blur(key, event.relatedTarget)}
            onChange={event => {
              editor.change(key, event.currentTarget)
              void editor.save(key)
            }}>
            <option value="">請選擇</option>
            {behaviorRatings.map(rating => <option key={rating}>{rating}</option>)}
          </select>
          {originals?.has(key) && <CommentHistoryOriginal originals={originals} field={key} />}
        </div>)}
        {textField(suggestionKey, '具體建議')}
      </fieldset>) : assessmentPanels.records.fields.map(({ key, label }) => textField(key, label))}
  </div>
}
