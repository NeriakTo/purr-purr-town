import { useId, useLayoutEffect, useRef, useState } from 'react'
import Avatar from '../avatar/Avatar.jsx'
import { AVATAR_CATALOG, avatarName, parseAvatarKey } from '../avatar/catalog.js'
import { occupiedAvatarKeys } from '../avatar/roster-avatars.js'

const avatarText = value => avatarName(parseAvatarKey(value)) ?? '沒有頭像'

export default function PassportAvatarPicker({ current, value, students, studentId, disabled, setValue, cancelOnEscapeRef, savedId }) {
  const id = useId()
  const [session, setOpening] = useState(null)
  const opening = session?.savedId === savedId ? session : null
  const opener = useRef(null)
  const group = useRef(null)
  const cancelButton = useRef(null)
  const openingFocus = useRef(null)
  const occupied = occupiedAvatarKeys(students, studentId)
  const currentKey = parseAvatarKey(current)
  const selectedKey = parseAvatarKey(value)
  const available = AVATAR_CATALOG.filter(({ key }) => !occupied.has(key))
  const tabKey = occupied.has(selectedKey) ? available[0]?.key : selectedKey ?? available[0]?.key

  function close() {
    setOpening(null)
    if (!opener.current?.matches(':disabled')) opener.current?.focus()
  }

  function cancel() {
    if (value !== opening.value) setValue(opening.value)
    close()
  }

  useLayoutEffect(() => {
    if (!opening) return
    cancelOnEscapeRef.current = cancel
    return () => { cancelOnEscapeRef.current = null }
  })

  useLayoutEffect(() => {
    if (!opening || openingFocus.current === opening) return
    openingFocus.current = opening
    const initial = group.current?.querySelector('[data-avatar-option="' + opening.focusKey + '"]')
    const target = initial ?? cancelButton.current
    target?.focus()
  }, [opening])

  useLayoutEffect(() => {
    if (session && session.savedId !== savedId && !opener.current?.matches(':disabled')) opener.current?.focus()
  }, [session, savedId])

  function select(key) {
    if (!disabled && !occupied.has(key)) setValue('v2:' + key)
  }

  function onKey(event, key) {
    if (disabled) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      select(key)
      return
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step || !available.length) return
    event.preventDefault()
    const index = available.findIndex(entry => entry.key === key)
    const next = available[(index < 0 ? (step > 0 ? 0 : available.length - 1) : index + step + available.length) % available.length].key
    select(next)
    group.current?.querySelector('[data-avatar-option="' + next + '"]')?.focus()
  }

  return <div className="ppt-passport-avatar-edit">
    <div className="ppt-passport-line">
      <strong>頭像</strong>
      <span className="ppt-passport-avatar-preview" aria-label="目前頭像">
        <Avatar value={current} />{avatarText(current)}
      </span>
      {selectedKey !== currentKey && <span className="ppt-passport-avatar-preview"><Avatar value={value} />{avatarText(value)}</span>}
      <button type="button" className="ppt-button" ref={opener} disabled={disabled}
        aria-expanded={Boolean(opening)} aria-controls={opening ? id : undefined}
        onClick={() => { if (!opening) setOpening({ value, focusKey: currentKey ?? tabKey, savedId }) }}>更換頭像</button>
    </div>
    {opening && <div id={id}>
      {!available.length && <p role="status">目前沒有可選的頭像</p>}
      <div ref={group} className="ppt-passport-avatar-grid" role="radiogroup" aria-label="選擇頭像" aria-disabled={disabled}>
        {AVATAR_CATALOG.map(({ name, key }) => {
          const taken = occupied.has(key)
          const checked = selectedKey === key
          return <div key={key} className="ppt-passport-avatar-option" role="radio" aria-checked={checked}
            aria-disabled={disabled || taken} tabIndex={!disabled && key === tabKey ? 0 : -1}
            data-avatar-option={key} onClick={() => select(key)} onKeyDown={event => onKey(event, key)}>
            <Avatar value={'v2:' + key} /><span>{name}</span>
            {key === currentKey && <span>目前頭像</span>}
            {taken && <span>同班已使用</span>}
          </div>
        })}
      </div>
      <button type="button" className="ppt-button ppt-passport-avatar-cancel" ref={cancelButton} onClick={cancel}>取消選圖</button>
    </div>}
  </div>
}
