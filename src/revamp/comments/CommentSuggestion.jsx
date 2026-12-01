import { suggestionFields } from './comment-generation.js'

export default function CommentSuggestion({ person, suggestion, disabled, adopt }) {
  if (!suggestion) return null
  const { candidate, pending } = suggestion
  const fields = suggestionFields(person.projected, candidate)
  return <section className="ppt-comments__suggestion">
    <h3>建議稿</h3>
    {candidate.motto && <p><strong>箴言</strong> {candidate.motto}</p>}
    {candidate.comment && <p><strong>評語</strong> {candidate.comment}</p>}
    <button type="button" className="ppt-button" disabled={disabled || pending || !Object.keys(fields).length}
      onClick={() => void adopt(candidate)}>用建議稿</button>
  </section>
}
