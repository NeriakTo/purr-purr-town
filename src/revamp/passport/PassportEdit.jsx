import { useId, useLayoutEffect, useRef, useState } from 'react'
import { avatarName, parseAvatarKey } from '../avatar/catalog.js'
import LookChoice from '../ui/LookChoice.jsx'
import PassportAvatarPicker from './PassportAvatarPicker.jsx'
import { ENROLLMENT } from './passport-model.js'

const FIELD_LABELS = { name: '村民姓名', seat_number: '座號', avatar: '頭像', enrollment_status: '在學狀態', exempt_subjects: '不用交的科目' }

function formatField(value, key) {
  if (key === 'avatar') return avatarName(parseAvatarKey(value)) ?? '沒有頭像'
  if (key === 'enrollment_status') return ENROLLMENT[value]
  if (key === 'exempt_subjects') return value.join('、') || '尚未設定'
  return value
}

const destinationSelectors = {
  name: '[data-passport-edit-name]',
  seat_number: '.ppt-passport-seat',
  avatar: '.ppt-passport-avatar-edit button',
  enrollment_status: 'input[name="enrollment"]:checked',
  exempt_rules: '[data-exempt-subject]',
  exempt_subjects: '[data-exempt-subject]',
}

export default function PassportEdit({ model, draft, setDraft, disabled, conflictFields, latest, onReview, onRestore, canSave, onSave, onCancel, studentId, cancelAvatarPicker, editSavedId,
  destination, originalText }) {
  const form = useRef(null)
  const enrollmentLabel = useId()
  useLayoutEffect(() => {
    if (!destination) return
    const frame = requestAnimationFrame(() => {
      const target = form.current?.querySelector(destinationSelectors[destination])
      if (target && !target.matches(':disabled')) target.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [destination])
  const set = (name, value) => setDraft({ ...draft, [name]: value })
  const [retainedSubjects, setRetainedSubjects] = useState([])
  const subjects = [...new Set([...model.subjects, ...(model.student.exempt_subjects ?? []),
    ...retainedSubjects, ...draft.exempt_subjects])]
  const selectedSubjects = new Set(draft.exempt_subjects)

  function toggleSubject(subject) {
    setRetainedSubjects(subjects.filter(name => !model.subjects.includes(name)))
    set('exempt_subjects', subjects.filter(name => selectedSubjects.has(name) !== (name === subject)))
  }

  return (
    <form className="ppt-passport-edit" ref={form}
      onSubmit={event => { event.preventDefault(); if (canSave) onSave(event.nativeEvent.submitter) }}>
      {originalText && <p className="ppt-history-original">{originalText}</p>}
      {conflictFields && (
        <section aria-label="目前資料" className="ppt-passport-card">
          {conflictFields.length > 0 && (
            <ul>
              {conflictFields.map(key => <li key={key}>{FIELD_LABELS[key]}目前為 {formatField(latest[key], key)}</li>)}
            </ul>
          )}
          <button type="button" className="ppt-button" disabled={disabled} onClick={onReview}>保留我的變更</button>
        </section>
      )}
      {onRestore && <button type="button" className="ppt-button" disabled={disabled} onClick={onRestore}>重新編輯沒存成的變更</button>}
      <fieldset disabled={disabled}>
        <div className="ppt-passport-fields">
          <label>村民姓名<input data-passport-edit-name value={draft.name} maxLength={100}
            onChange={event => set('name', event.target.value)} /></label>
          <label>座號<input className="ppt-passport-seat" inputMode="numeric" value={draft.seat_number} onChange={event => set('seat_number', event.target.value)} /></label>
          <label>所屬小隊<select disabled value={model.group} onChange={() => {}}><option>{model.group}</option></select></label>
        </div>
      </fieldset>
      <PassportAvatarPicker current={model.student.avatar ?? null} value={draft.avatar} students={model.students}
        groupKey={model.student.group_key} studentId={studentId} disabled={disabled} setValue={avatar => set('avatar', avatar)}
        cancelOnEscapeRef={cancelAvatarPicker} savedId={editSavedId} />
      <fieldset disabled={disabled}>
        <div className="ppt-passport-enrollment" role="group" aria-labelledby={enrollmentLabel}>
          <span id={enrollmentLabel}>在學狀態</span>
          <div className="ppt-passport-actions ppt-look-seg">
            {Object.entries(ENROLLMENT).map(([value, text]) => (
              <label className="ppt-button ppt-look-seg__item" key={value}>
                <input type="radio" name="enrollment" value={value} checked={draft.enrollment_status === value}
                  onChange={() => set('enrollment_status', value)} />
                {text}
              </label>
            ))}
          </div>
        </div>
        <section className="ppt-passport-card">
          <div className="ppt-passport-line"><h3>不用交的科目</h3></div>
          <div className="ppt-passport-subjects">
            {subjects.map(subject => <LookChoice key={subject} type="button" className="ppt-button"
              data-exempt-subject aria-pressed={selectedSubjects.has(subject)}
              disabled={!selectedSubjects.has(subject) && selectedSubjects.size >= 50}
              onClick={() => toggleSubject(subject)}><span>{subject}</span></LookChoice>)}
          </div>
        </section>
      </fieldset>
      <div className="ppt-passport-actions ppt-passport-footer">
        <button type="button" className="ppt-button ppt-look-btn" onClick={event => onCancel(event.currentTarget)}>取消</button>
        <button className="ppt-button ppt-nested-button--primary ppt-look-btn ppt-look-btn--primary" disabled={!canSave}>儲存變更</button>
      </div>
    </form>
  )
}
