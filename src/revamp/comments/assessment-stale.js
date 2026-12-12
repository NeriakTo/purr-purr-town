import { saveAssessmentType } from '../ops/comment-assessment.definitions.js'
import { assessmentPanels } from './assessment-editor-fields.js'
import { openCommentConflict } from './open-comment-conflict.js'

export function localAssessmentIssues(kind, drafts) {
  return assessmentPanels[kind].fields.filter(({ key }) => drafts[key]?.stale).map(({ key }) => ({
    localField: key, code: 'STALE_STATE',
    operation: { type: saveAssessmentType, payload: { ...drafts[key].key, [key]: drafts[key].value } },
  }))
}

export function focusLocalAssessmentIssue(draft) {
  draft.element.closest('.ppt-comments__assessment')?.querySelector('.ppt-comments__issue')?.focus()
}

export function openAssessmentConflict({ entry, person, parent, returnFocus, readOnly, editor, issueAction }) {
  const { localField } = entry
  const reviewed = person.assessment.expect
  openCommentConflict({
    entry, person, parent, returnFocus, readOnly,
    retry: localField ? () => editor.resolveStale(localField, true, reviewed) : () => issueAction(entry, true, reviewed),
    discard: localField ? () => editor.resolveStale(localField, false) : () => issueAction(entry, false),
  })
}
