import { useId, useLayoutEffect, useRef } from 'react'
import { avatarName, parseAvatarKey } from '../avatar/catalog.js'
import PassportAvatarPicker from './PassportAvatarPicker.jsx'
import { ENROLLMENT } from './passport-model.js'

const FIELD_LABELS = { name: '村民姓名', seat_number: '座號', avatar: '頭像', enrollment_status: '在學狀態', rules: '自動免交規則' }

function formatField(value, key) {
  if (key === 'avatar') return avatarName(parseAvatarKey(value)) ?? '沒有頭像'
  if (key === 'enrollment_status') return ENROLLMENT[value]
  if (key === 'rules') return value.map(rule => rule.keyword + '（' + rule.taskType + '）').join('、') || '尚未設定任何規則'
  return value
}

const destinationSelectors = {
  name: '[data-passport-edit-name]',
  seat_number: '.ppt-passport-seat',
  avatar: '.ppt-passport-avatar-edit button',
  enrollment_status: 'input[name="enrollment"]:checked',
}

export default function PassportEdit({ model, draft, setDraft, disabled, conflictFields, latest, onReview, onRestore, canSave, onSave, onCancel, studentId, cancelAvatarPicker, editSavedId,
  destination, originalText }) {
  const form = useRef(null)
  const enrollmentLabel = useId()
  useLayoutEffect(() => {
    if (!destination) return
    const frame = requestAnimationFrame(() => {
      const target = destination === 'exempt_rules' ?
        form.current?.querySelector('.ppt-passport-rule input') ?? form.current?.querySelector('[data-add-exempt-rule]') :
        form.current?.querySelector(destinationSelectors[destination])
      if (target && !target.matches(':disabled')) target.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [destination])
  const set = (name, value) => setDraft({ ...draft, [name]: value })
  const setRule = (index, key, value) => set('rules', draft.rules.map((rule, position) =>
    position === index ? { ...rule, [key]: value } : rule))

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
          <div className="ppt-passport-line">
            <h3>自動免交規則</h3>
            <button type="button" className="ppt-button ppt-look-btn" data-add-exempt-rule disabled={draft.rules.length >= 50}
              onClick={() => set('rules', [...draft.rules, { keyword: '', taskType: model.types[0] }])}>新增規則</button>
          </div>
          {draft.rules.length === 0 && <p>尚未設定任何規則</p>}
          {draft.rules.map((rule, index) => (
            <div className="ppt-passport-fields ppt-passport-rule" key={index}>
              <label>關鍵字<input value={rule.keyword} onChange={event => setRule(index, 'keyword', event.target.value)} /></label>
              <label>任務類型<select value={rule.taskType} onChange={event => setRule(index, 'taskType', event.target.value)}>
                {!model.types.includes(rule.taskType) && <option>{rule.taskType}</option>}
                {model.types.map(type => <option key={type}>{type}</option>)}
              </select></label>
              <button type="button" className="ppt-button ppt-look-btn"
                onClick={() => set('rules', draft.rules.filter((_, position) => index !== position))}>移除</button>
            </div>
          ))}
        </section>
      </fieldset>
      <div className="ppt-passport-actions ppt-passport-footer">
        <button type="button" className="ppt-button ppt-look-btn" onClick={event => onCancel(event.currentTarget)}>取消</button>
        <button className="ppt-button ppt-nested-button--primary ppt-look-btn ppt-look-btn--primary" disabled={!canSave}>儲存變更</button>
      </div>
    </form>
  )
}
