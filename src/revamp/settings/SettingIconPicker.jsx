import { useState } from 'react'
import { EMOJI_LIBRARY } from '../../utils/constants.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'

export function SettingIconPicker({ value, onSelect, close }) {
  const [custom, setCustom] = useState('')
  const valid = /^\p{Emoji}(?:\p{Emoji}|\u200d|\uFE0F|\u20E3)*$/u.test(custom)
    && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(custom)
  function choose(icon) {
    onSelect(icon)
    close()
  }
  return <div className="ppt-settings-child">
    {EMOJI_LIBRARY.map(({ label, icons }) => <section className="ppt-settings__section" key={label}>
      <h3>{label}</h3>
      <div className="ppt-settings__actions">
        {Object.entries(icons).map(([icon, name]) => <button type="button" className="ppt-button" key={icon}
          aria-label={name} aria-pressed={value === icon} onClick={() => choose(icon)}>{icon}</button>)}
      </div>
    </section>)}
    <label>自訂 Emoji
      <input value={custom} onChange={event => setCustom(event.target.value)} maxLength={32} />
    </label>
    <NestedActions>
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={!valid} onClick={() => choose(custom)}>確定</NestedButton>
    </NestedActions>
  </div>
}
