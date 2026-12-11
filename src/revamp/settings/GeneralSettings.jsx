import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { schoolCommentClassFields, schoolCommentClassKey } from '../ops/settings.definitions.js'
import DateField from '../ui/DateField.jsx'
import { taskTypeCardTones } from '../ui/task-type-tone.js'
import { SettingsHistoryOriginal } from './settings-history-destination.jsx'
import { useSettingsHistoryDestination } from './settings-history-destination.js'
import SubjectsSettings from './SubjectsSettings.jsx'

import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'

const classFields = {
  name: '村莊名稱',
  alias: '村莊別名（選填）',
  school_year: '學年度',
}
const dateFields = [
  ['midterm', 'start', '期中 起'], ['midterm', 'end', '期中 迄'],
  ['final', 'start', '期末 起'], ['final', 'end', '期末 迄'],
]

function MaintenanceCode({ value }) {
  const [open, setOpen] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const timer = useRef(null)
  const generation = useRef(0)
  const firstButton = useRef(null)

  useEffect(() => () => {
    generation.current += 1
    clearTimeout(timer.current)
  }, [])

  function toggle() {
    generation.current += 1
    clearTimeout(timer.current)
    setFeedback(null)
    setOpen(!open)
    firstButton.current?.focus()
  }

  async function copy() {
    const attempt = ++generation.current
    clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(value)
      if (generation.current !== attempt) return
      setFeedback('copied')
      timer.current = setTimeout(() => setFeedback(null), 2000)
    } catch {
      if (generation.current === attempt) setFeedback('failed')
    }
  }

  return <div className="ppt-settings__maintenance">
    <span>維護用代碼</span>
    {open && <code className="ppt-look-mono">{value}</code>}
    <button ref={firstButton} type="button" className="ppt-look-btn" aria-expanded={open ? undefined : false} onClick={open ? copy : toggle}>
      {open ? <>
        <AppearanceIcon><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></AppearanceIcon>
        {feedback === 'copied' ? '已複製' : '複製'}
      </> : '顯示'}
    </button>
    {open && <button type="button" className="ppt-look-btn" aria-expanded="true" onClick={toggle}>收起</button>}
    {feedback === 'failed' && <span role="alert">無法複製維護用代碼</span>}
  </div>
}

export function GeneralSettings({ info, taskTypes, subjects, periods, classId, schoolClass, schoolClassLocked, onSchoolClass, onInfo, onTypes, onSubjects, onPeriods,
  onPeriodInvalid, entryPage, onEntry, entryFailed, disabled, affected, classField, originalText, destination: historyDestination }) {
  const [newType, setNewType] = useState('')
  const [problem, setProblem] = useState('')
  const typeInput = useRef(null)
  const infoSection = useRef(null)
  const destination = useRef(null)
  const destinationProps = useSettingsHistoryDestination(historyDestination)
  const typesDestination = historyDestination?.key === 'taskTypes' ? historyDestination : undefined
  const periodsDestination = historyDestination?.key === 'semesterPeriods' ? historyDestination : undefined
  const hasInfo = Boolean(info)
  useLayoutEffect(() => {
    if (!hasInfo || !classField) return
    const frame = requestAnimationFrame(() => {
      const field = destination.current
      const target = field && !field.disabled ? field : infoSection.current
      target?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [hasInfo, classField])

  function add(event) {
    event.preventDefault()
    const name = newType.trim()
    if (!name) return
    if (taskTypes.includes(name)) return setProblem('任務類型不能重複')
    onTypes([...taskTypes, name])
    setNewType('')
    setProblem('')
  }

  function deleteType(name, returnFocus) {
    if (taskTypes.length <= 1) return setProblem('至少保留一個任務類型')
    openNestedDialog({
      title: `刪除任務類型「${name}」？`, returnFocus,
      content: ({ close }) => <>
        <p>已發布的作業不受影響，類型名稱照舊顯示</p>
        <NestedActions>
          <NestedButton onClick={close}>取消</NestedButton>
          <NestedButton primary onClick={() => {
            onTypes(taskTypes.filter(type => type !== name))
            setProblem('')
            close()
            requestAnimationFrame(() => typeInput.current?.focus())
          }}>刪除</NestedButton>
        </NestedActions>
      </>,
    })
  }

  return <>
    {info && <>
      <section className="ppt-settings__section ppt-settings__info" ref={infoSection} data-history-destination={Boolean(classField) || undefined}
        tabIndex={classField ? -1 : undefined}
        data-affected={affected.has('class') || affected.has(schoolCommentClassKey) || undefined}>
        <h3>村莊基本資訊</h3>
        {classField && originalText && <p className="ppt-history-original">{originalText}</p>}
        <div className="ppt-settings__fields">
          {Object.entries(classFields).map(([key, label]) => <label key={key}>{label}
            <input ref={key === classField ? destination : undefined}
              value={info[key] ?? ''} disabled={disabled} aria-invalid={affected.has('class') || undefined}
              onChange={event => onInfo({ ...info, [key]: event.target.value })} />
          </label>)}
          {Object.entries(schoolCommentClassFields).map(([key, { label }]) => <label key={key}>{label}
            <input ref={key === classField ? destination : undefined} inputMode="numeric"
              value={schoolClass[key] ?? ''} disabled={disabled || schoolClassLocked}
              aria-invalid={affected.has(schoolCommentClassKey) || undefined}
              onChange={event => onSchoolClass({ ...schoolClass, [key]: event.target.value })} />
          </label>)}
          <label>村長姓名
            <input ref={classField === 'teacher_name' ? destination : undefined}
              value={info.teacher_name} disabled={disabled} aria-invalid={affected.has('class') || undefined}
              onChange={event => onInfo({ ...info, teacher_name: event.target.value })} />
          </label>
        </div>
        {!classField && <MaintenanceCode value={classId} />}
      </section>
      <section className="ppt-settings__section ppt-settings__types" data-affected={affected.has('taskTypes') || undefined}
        {...(typesDestination && destinationProps)}>
        <h3>任務類型</h3>
        <SettingsHistoryOriginal destination={typesDestination} />
        <div className="ppt-settings__actions">
          {taskTypes.map(name => <span className="ppt-look-pill ppt-settings__chip" key={name} style={taskTypeCardTones(name)}><span>{name}</span>
            <button type="button" disabled={disabled} aria-label={`刪除任務類型：${name}`}
              onClick={event => deleteType(name, event.currentTarget)}><AppearanceIcon><path d="M6 6l12 12M18 6L6 18"/></AppearanceIcon></button>
          </span>)}
        </div>
        <form className="ppt-settings__add" onSubmit={add}>
          <input ref={typeInput} aria-label="新任務類型" value={newType} disabled={disabled}
            data-history-field={typesDestination ? 'newType' : undefined}
            aria-invalid={affected.has('taskTypes') || undefined}
            onChange={event => { setNewType(event.target.value); setProblem('') }} />
          <button type="submit" className="ppt-look-btn" disabled={disabled || !newType.trim()}><AppearanceIcon><path d="M12 5v14M5 12h14"/></AppearanceIcon>新增</button>
        </form>
        {problem && <p role="alert">{problem}</p>}
      </section>
      <section className="ppt-settings__section ppt-settings__periods" data-affected={affected.has('semesterPeriods') || undefined}
        {...(periodsDestination && destinationProps)}>
        <h3>學期區間</h3>
        <SettingsHistoryOriginal destination={periodsDestination} />
        <div className="ppt-settings__fields">
          {dateFields.map(([key, field, label]) => <label key={label}>{label}
            <DateField disabled={disabled} value={periods[key]?.[field] ?? ''}
              data-history-field={periodsDestination ? key + '.' + field : undefined}
              aria-invalid={affected.has('semesterPeriods') || undefined}
              onInvalidChange={invalid => onPeriodInvalid(key + '.' + field, invalid)}
              onChange={value => onPeriods({
                ...periods, [key]: { ...periods[key], [field]: value || null },
              })} />
          </label>)}
        </div>
      </section>
      <SubjectsSettings subjects={subjects} onSubjects={onSubjects} disabled={disabled} affected={affected.has('subjects')}
        destination={historyDestination?.key === 'subjects' ? historyDestination : undefined} />
    </>}
    <section className="ppt-settings__section ppt-settings__entry">
      <h3>選班後先到</h3>
      <label className={entryPage === 'work' ? 'ppt-look-check ppt-look-check--on' : 'ppt-look-check'}>
        <input type="checkbox" className="ppt-look-check__input" checked={entryPage === 'work'} disabled={!entryPage}
        onChange={event => onEntry(event.target.checked ? 'work' : 'map')} />
        <span className="ppt-look-check__box" aria-hidden="true">
          <AppearanceIcon><path d="M5 12.5l4.5 4.5L19 7.5"/></AppearanceIcon>
        </span>
        下次直接進工作畫面
      </label>
      {entryFailed && <p role="alert">無法儲存進班開關</p>}
    </section>
  </>
}
