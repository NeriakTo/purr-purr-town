import { useRef, useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import { useSettingsHistoryDestination } from './settings-history-destination.js'
import { SettingsHistoryOriginal } from './settings-history-destination.jsx'

export default function SubjectsSettings({ subjects, onSubjects, disabled, affected, destination }) {
  const [newSubject, setNewSubject] = useState('')
  const [problem, setProblem] = useState('')
  const input = useRef(null)
  const destinationProps = useSettingsHistoryDestination(destination)

  function add(event) {
    event.preventDefault()
    const name = newSubject.trim()
    if (!name || disabled) return
    if (subjects.includes(name)) return setProblem('科目不能重複')
    onSubjects([...subjects, name])
    setNewSubject('')
    setProblem('')
  }

  function deleteSubject(name, returnFocus) {
    if (subjects.length <= 1) return setProblem('至少保留一個科目')
    openNestedDialog({
      title: `刪除科目「${name}」？`, returnFocus,
      content: ({ close }) => <>
        <p>已發布的作業不受影響</p>
        <NestedActions>
          <NestedButton onClick={close}>取消</NestedButton>
          <NestedButton primary onClick={() => {
            onSubjects(subjects.filter(subject => subject !== name))
            setProblem('')
            close()
            requestAnimationFrame(() => input.current?.focus())
          }}>刪除</NestedButton>
        </NestedActions>
      </>,
    })
  }

  return <section className="ppt-settings__section ppt-settings__subjects" data-affected={affected || undefined}
    {...destinationProps}>
    <h3>科目</h3>
    <SettingsHistoryOriginal destination={destination} />
    <div className="ppt-settings__actions">
      {subjects.map(name => <span className="ppt-look-pill ppt-settings__chip" key={name}><span>{name}</span>
        <button type="button" disabled={disabled} aria-label={`刪除科目：${name}`}
          onClick={event => deleteSubject(name, event.currentTarget)}><AppearanceIcon><path d="M6 6l12 12M18 6L6 18"/></AppearanceIcon></button>
      </span>)}
    </div>
    <form className="ppt-settings__add" onSubmit={add}>
      <input ref={input} aria-label="新科目" maxLength={50} value={newSubject} disabled={disabled}
        data-history-field={destination ? 'newSubject' : undefined} aria-invalid={affected || undefined}
        onChange={event => { setNewSubject(event.target.value); setProblem('') }} />
      <button type="submit" className="ppt-look-btn" disabled={disabled || !newSubject.trim()}><AppearanceIcon><path d="M12 5v14M5 12h14"/></AppearanceIcon>新增</button>
    </form>
    {problem && <p role="alert">{problem}</p>}
  </section>
}
