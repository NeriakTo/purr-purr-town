import { useId, useLayoutEffect, useRef, useState } from 'react'
import Avatar from '../avatar/Avatar.jsx'
import { AVATAR_CATALOG, avatarName, parseAvatarKey } from '../avatar/catalog.js'
import { occupiedAvatarKeys } from '../avatar/roster-avatars.js'
import LookChoice from '../ui/LookChoice.jsx'

const avatarText = value => avatarName(parseAvatarKey(value)) ?? '沒有頭像'

export default function PassportAvatarPicker({ current, value, groupKey, students, studentId, disabled, setValue, cancelOnEscapeRef, savedId }) {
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
  const tabKey = selectedKey ?? AVATAR_CATALOG[0].key
  const squadColor = typeof groupKey === 'string' && /^[a-f]$/i.test(groupKey)
    ? 'var(--ppt-look-flag-' + groupKey.toLowerCase() + ')' : undefined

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
    if (!disabled) setValue('v2:' + key)
  }

  function onKey(event, key) {
    if (disabled) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      select(key)
      return
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const index = AVATAR_CATALOG.findIndex(entry => entry.key === key)
    const next = AVATAR_CATALOG[(index + step + AVATAR_CATALOG.length) % AVATAR_CATALOG.length].key
    select(next)
    group.current?.querySelector('[data-avatar-option="' + next + '"]')?.focus()
  }

  return <div className="ppt-passport-avatar-edit" style={{ '--sq': squadColor }}>
    <div className="ppt-passport-line">
      <strong>頭像</strong>
      <span className="ppt-passport-avatar-preview" aria-label="目前頭像">
        <span className="ppt-passport-avatar-ring"><Avatar value={current} displaySize={44} preferHighDensity /></span>
        {avatarText(current)}
      </span>
      {selectedKey !== currentKey && <span className="ppt-passport-avatar-preview">
        <span className="ppt-passport-avatar-ring"><Avatar value={value} displaySize={44} preferHighDensity /></span>
        {avatarText(value)}
      </span>}
      <button type="button" className="ppt-button ppt-look-btn" ref={opener} disabled={disabled}
        aria-expanded={Boolean(opening)} aria-controls={opening ? id : undefined}
        onClick={() => { if (!opening) setOpening({ value, focusKey: tabKey, savedId }) }}>更換頭像</button>
    </div>
    {opening && <div id={id}>
      <div ref={group} className="ppt-passport-avatar-grid" role="radiogroup" aria-label="選擇頭像" aria-disabled={disabled}>
        {AVATAR_CATALOG.map(({ name, key }) => {
          const taken = occupied.has(key)
          const checked = selectedKey === key
          return <LookChoice as="div" key={key} className="ppt-passport-avatar-option" role="radio" aria-checked={checked} selected={checked}
            aria-disabled={disabled} tabIndex={!disabled && key === tabKey ? 0 : -1}
            data-avatar-option={key} onClick={() => select(key)} onKeyDown={event => onKey(event, key)}>
            <Avatar value={'v2:' + key} /><span>{name}</span>
            {key === currentKey && <span>目前頭像</span>}
            {taken && <span>同班已使用</span>}
          </LookChoice>
        })}
      </div>
      <button type="button" className="ppt-button ppt-passport-avatar-cancel" ref={cancelButton} onClick={cancel}>取消選圖</button>
    </div>}
  </div>
}
