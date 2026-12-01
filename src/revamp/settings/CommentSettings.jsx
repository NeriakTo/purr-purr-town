export function CommentSettings({ semester, setSemester, inferred, semesterLocked, disabled, affected }) {
  return <div className="ppt-settings__v26">
    <section className="ppt-settings__section" data-affected={affected.has('currentSemester') || undefined}>
      <h3>當前學期</h3>
      <div className="ppt-settings__fields">
        <label>學期<input value={semester} disabled={disabled || semesterLocked}
          onChange={event => setSemester(event.target.value)} /></label>
      </div>
      {semester === '' && <p>{inferred}</p>}
    </section>
  </div>
}
