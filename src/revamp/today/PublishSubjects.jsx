import { useId, useRef, useState } from 'react'
import LineIcon from '../plaza/LineIcon.jsx'
import LookChoice from '../ui/LookChoice.jsx'

export function PublishSubjects({ subjects, subject, onChange, disabled }) {
  const labelId = useId()
  const group = useRef(null)
  const toggle = name => onChange(subject === name ? null : name)

  function onKey(event, index) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      toggle(subjects[index])
      return
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const next = (index + step + subjects.length) % subjects.length
    onChange(subjects[next])
    group.current?.children[next]?.focus()
  }

  return <div role="radiogroup" aria-labelledby={labelId} className="ppt-today-form__field">
    <span id={labelId} className="ppt-today-form__label">科目（選填）</span>
    <div ref={group} className="ppt-publish-subjects">
      {subjects.map((name, index) => (
        <LookChoice key={name} type="button" role="radio" className="ppt-publish-subject"
          aria-checked={subject === name} selected={subject === name}
          tabIndex={name === (subject ?? subjects[0]) ? 0 : -1} disabled={disabled}
          onClick={() => toggle(name)} onKeyDown={event => onKey(event, index)}>
          <span>{name}</span>
        </LookChoice>
      ))}
    </div>
  </div>
}

export function PublishExemptions({ students }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  if (!students.length) return null
  return <div className="ppt-publish-exemptions">
    <button type="button" className="ppt-plaza-fold" aria-expanded={open} aria-controls={open ? listId : undefined}
      onClick={() => setOpen(value => !value)}>
      <span>{`不用交 ${students.length} 人`}</span>
      <LineIcon name={open ? 'chevD' : 'chevR'} />
    </button>
    {open && <ul id={listId}>
      {students.map(({ id, seat, name, reason }) => <li key={id}>
        {seat != null && <b>{String(seat).padStart(2, '0')}</b>}<span>{name}</span><span>{reason}</span>
      </li>)}
    </ul>}
  </div>
}
