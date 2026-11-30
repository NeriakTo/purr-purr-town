import { useId, useState } from 'react'
import { useDraggable } from '@dnd-kit/core'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { SettingIconPicker } from '../settings/SettingIconPicker.jsx'
import { SeatingAvatar } from './SeatingAvatar.jsx'
import { objectLabel, presetObjects, studentLabel, waitingStudents } from './seating-model.js'

function Source({ source, label, avatar, icon, disabled, selected, onChoose }) {
  const { setNodeRef, listeners } = useDraggable({ id: source.student ? 'waiting:' + source.student : 'object:' + source.object,
    data: { item: source }, disabled })
  return <button type="button" ref={setNodeRef} {...listeners} className="ppt-seating__source"
    aria-label={label} aria-pressed={Boolean(selected && (source.student
      ? selected.student === source.student && !selected.from : selected.object === source.object))}
    disabled={disabled} onClick={() => onChoose(source)}>
    {avatar !== undefined && <SeatingAvatar value={avatar} />}
    {icon && <span aria-hidden="true">{icon}</span>}
    <span>{label}</span>
  </button>
}

function ObjectForm({ disabled, onAdd, onCancel, onProblem }) {
  const [name, setName] = useState('')
  const [icon, setIcon] = useState('📦')

  function pickIcon(event) {
    openNestedDialog({
      title: '選圖示', returnFocus: event.currentTarget,
      content: ({ close }) => <SettingIconPicker value={icon} onSelect={setIcon} close={close} />,
    })
  }

  function submit(event) {
    event.preventDefault()
    const label = name.trim()
    if (!label) {
      onProblem('請輸入物件名稱')
      return
    }
    onAdd({ id: 'obj_' + globalThis.crypto.randomUUID(), label, icon })
  }

  return <form className="ppt-seating__object-form" onSubmit={submit}>
    <label>物件名稱 <input value={name} onChange={event => setName(event.target.value)} maxLength={100} disabled={disabled} /></label>
    <button type="button" className="ppt-button" onClick={pickIcon} disabled={disabled}>
      <span aria-hidden="true">{icon} </span>選圖示
    </button>
    <div className="ppt-seating__object-actions">
      <button type="button" className="ppt-button" onClick={onCancel}>取消</button>
      <button type="submit" className="ppt-button" disabled={disabled}>新增</button>
    </div>
  </form>
}

export function SeatingPanel({ value, students, disabled, selected, onChoose, onAdd, onRemove, onProblem, focusGrid }) {
  const id = useId()
  const [tab, setTab] = useState('students')
  const [expanded, setExpanded] = useState(false)
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const waiting = waitingStudents(value, students, '')
  const visible = waitingStudents(value, students, search)

  function switchTab(event, target) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'students' : event.key === 'End' ? 'objects' :
      target === 'students' ? 'objects' : 'students'
    setTab(next)
    event.currentTarget.parentElement.querySelector(`[data-seating-tab="${next}"]`)?.focus()
  }

  const source = object => <Source source={{ object: object.id }} label={objectLabel(object)} icon={object.icon}
    {...{ disabled, selected, onChoose }} />

  return <aside className="ppt-seating__panel" data-expanded={expanded}>
    <button type="button" className="ppt-seating__panel-toggle" aria-expanded={expanded} aria-controls={id}
      aria-label={expanded ? '收起' : '展開'} onClick={() => setExpanded(!expanded)}>
      <span>還沒入座 {waiting.length} 人</span><span>物件</span><span>{expanded ? '收起' : '展開'}</span>
    </button>
    <div id={id} className="ppt-seating__pane"
      onKeyDown={event => {
        if (selected && event.target.matches('.ppt-seating__source') && ['ArrowDown', 'ArrowRight'].includes(event.key)) {
          event.preventDefault()
          focusGrid()
        }
      }}>
      <div className="ppt-seating__tabs" role="tablist">
        <button type="button" role="tab" id={id + '-students'} data-seating-tab="students"
          aria-controls={id + '-body'} aria-selected={tab === 'students'} tabIndex={tab === 'students' ? 0 : -1}
          onClick={() => setTab('students')} onKeyDown={event => switchTab(event, 'students')}>學生</button>
        <button type="button" role="tab" id={id + '-objects'} data-seating-tab="objects"
          aria-controls={id + '-body'} aria-selected={tab === 'objects'} tabIndex={tab === 'objects' ? 0 : -1}
          onClick={() => setTab('objects')} onKeyDown={event => switchTab(event, 'objects')}>物件</button>
      </div>
      <div className="ppt-seating__tab-body" id={id + '-body'} role="tabpanel" aria-labelledby={id + '-' + tab}>
        {tab === 'students' ? <>
          <div className="ppt-seating__student-tools">
            <span>還沒入座 {waiting.length} 人</span>
            <label>搜尋<input value={search} onChange={event => setSearch(event.target.value)}
              aria-label="搜尋還沒入座的學生" /></label>
          </div>
          <div className="ppt-seating__list">
            {visible.map(student => <Source key={student.id} source={{ student: student.id }} label={studentLabel(student)}
              avatar={student.avatar ?? null} {...{ disabled, selected, onChoose }} />)}
            {visible.length === 0 && <p className="ppt-seating__empty">
              {!students.size ? '沒有學生' : !waiting.length ? '全部已入座' : '無符合結果'}
            </p>}
          </div>
        </> : <>
          <div className="ppt-seating__list">
            {presetObjects.map(object => <div key={object.id}>{source(object)}</div>)}
            <div className="ppt-seating__custom">自訂</div>
            {value.custom_objects.map(object => <div key={object.id} className="ppt-seating__custom-row">
              {source(object)}
              <button type="button" className="ppt-button" aria-label={'移除自訂物件 ' + objectLabel(object)}
                onClick={() => onRemove(object.id)} disabled={disabled}>移除</button>
            </div>)}
          </div>
          <div className="ppt-seating__new">
            {adding ? <ObjectForm disabled={disabled}
              onAdd={object => { onAdd(object); onProblem(''); setAdding(false) }}
              onCancel={() => { onProblem(''); setAdding(false) }} onProblem={onProblem} /> :
              <button type="button" className="ppt-button ppt-seating__add"
                onClick={() => setAdding(true)} disabled={disabled}><span aria-hidden="true">＋ </span>新增物件</button>}
          </div>
        </>}
      </div>
    </div>
  </aside>
}
