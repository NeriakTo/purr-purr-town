import { useLayoutEffect, useRef, useState } from 'react'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { schoolCommentClassFields, schoolCommentClassKey } from '../ops/settings.definitions.js'
import { taskTypeTone } from '../ui/task-type-tone.js'

const classFields = {
  name: '村莊名稱',
  alias: '村莊別名（選填）',
  school_year: '學年度',
}
const dateFields = [
  ['midterm', 'start', '期中 起'], ['midterm', 'end', '期中 迄'],
  ['final', 'start', '期末 起'], ['final', 'end', '期末 迄'],
]

export function GeneralSettings({ info, taskTypes, periods, classId, schoolClass, schoolClassLocked, onSchoolClass, onInfo, onTypes, onPeriods,
  entryPage, onEntry, entryFailed, disabled, affected, classField, originalText }) {
  const [newType, setNewType] = useState('')
  const [problem, setProblem] = useState('')
  const typeInput = useRef(null)
  const infoSection = useRef(null)
  const destination = useRef(null)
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
      <section className="ppt-settings__section" ref={infoSection} data-history-destination={Boolean(classField) || undefined}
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
            <input inputMode="numeric" value={schoolClass[key] ?? ''} disabled={disabled || schoolClassLocked}
              aria-invalid={affected.has(schoolCommentClassKey) || undefined}
              onChange={event => onSchoolClass({ ...schoolClass, [key]: event.target.value })} />
          </label>)}
          <label>村長姓名
            <input ref={classField === 'teacher_name' ? destination : undefined}
              value={info.teacher_name} disabled={disabled} aria-invalid={affected.has('class') || undefined}
              onChange={event => onInfo({ ...info, teacher_name: event.target.value })} />
          </label>
        </div>
        {!classField && <p className="ppt-settings__pair"><span>班級代號</span><span>{classId}</span></p>}
      </section>
      <section className="ppt-settings__section" data-affected={affected.has('taskTypes') || undefined}>
        <h3>任務類型</h3>
        <div className="ppt-settings__actions">
          {taskTypes.map(name => <span className="ppt-settings__chip" key={name} style={{ '--task-type-tone': taskTypeTone(name) }}><span>{name}</span>
            <button type="button" disabled={disabled} aria-label={`刪除任務類型：${name}`}
              onClick={event => deleteType(name, event.currentTarget)}>×</button>
          </span>)}
        </div>
        <form className="ppt-settings__add" onSubmit={add}>
          <input ref={typeInput} aria-label="新任務類型" value={newType} disabled={disabled}
            aria-invalid={affected.has('taskTypes') || undefined}
            onChange={event => { setNewType(event.target.value); setProblem('') }} />
          <button type="submit" className="ppt-button" disabled={disabled || !newType.trim()}>新增</button>
        </form>
        {problem && <p role="alert">{problem}</p>}
      </section>
      <section className="ppt-settings__section" data-affected={affected.has('semesterPeriods') || undefined}>
        <h3>學期區間</h3>
        <div className="ppt-settings__fields">
          {dateFields.map(([key, field, label]) => <label key={label}>{label}
            <input type="date" disabled={disabled} value={periods[key]?.[field] ?? ''}
              aria-invalid={affected.has('semesterPeriods') || undefined}
              onChange={event => onPeriods({
                ...periods, [key]: { ...periods[key], [field]: event.target.value || null },
              })} />
          </label>)}
        </div>
      </section>
    </>}
    <section className="ppt-settings__section">
      <h3>選班後先到</h3>
      <label className="ppt-settings__check"><input type="checkbox" checked={entryPage === 'work'} disabled={!entryPage}
        onChange={event => onEntry(event.target.checked ? 'work' : 'map')} />
        下次直接進工作畫面
      </label>
      {entryFailed && <p role="alert">無法儲存進班開關</p>}
    </section>
  </>
}
