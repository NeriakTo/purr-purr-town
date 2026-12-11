import { SettingsHistoryOriginal } from './settings-history-destination.jsx'
import { useSettingsHistoryDestination } from './settings-history-destination.js'

export function CommentSettings({ semester, setSemester, inferred, semesterLocked, disabled, affected, destination }) {
  const destinationProps = useSettingsHistoryDestination(destination)
  return <div className="ppt-settings__v26">
    <section className="ppt-settings__section" data-affected={affected.has('currentSemester') || undefined} {...destinationProps}>
      <h3>當前學期</h3>
      <SettingsHistoryOriginal destination={destination} />
      <div className="ppt-settings__fields">
        <label>學期<input value={semester} disabled={disabled || semesterLocked}
          data-history-field={destination ? 'semester' : undefined}
          onChange={event => setSemester(event.target.value)} /></label>
      </div>
      {semester === '' && <p>{inferred}</p>}
    </section>
  </div>
}
