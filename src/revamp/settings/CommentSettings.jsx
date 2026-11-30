import { useState } from 'react'

export function CommentSettings({ password, setPassword, semester, setSemester, inferred, semesterLocked, disabled, affected }) {
  const [shown, setShown] = useState(false)
  return <div className="ppt-settings__v26">
    <section className="ppt-settings__section">
      <h3>老師密碼（防誤觸）</h3>
      <div className="ppt-settings__secret">
        <div className="ppt-settings__fields">
          <label>老師密碼<input type={shown ? 'text' : 'password'} value={password} autoComplete="off" disabled={disabled}
            onChange={event => setPassword(event.target.value)} /></label>
        </div>
        <button type="button" className="ppt-button" onClick={() => setShown(current => !current)}>{shown ? '遮住' : '顯示'}</button>
      </div>
    </section>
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
