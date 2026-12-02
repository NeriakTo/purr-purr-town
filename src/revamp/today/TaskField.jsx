import { cloneElement, useId } from 'react'

export default function TaskField({ label, children, hint, explicit = false }) {
  const id = useId()
  const hintId = id + '-hint'
  return (
    <div className="ppt-today-form__field">
      <label className="ppt-today-form__control">
        <span id={explicit ? id : undefined} className="ppt-today-form__label">{label}</span>
        {explicit ? cloneElement(children, { 'aria-labelledby': id, 'aria-describedby': hint ? hintId : undefined }) : children}
      </label>
      {hint && <span id={hintId} className="ppt-today-form__value">{hint}</span>}
    </div>
  )
}
