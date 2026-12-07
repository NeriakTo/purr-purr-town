import { useId, useLayoutEffect, useRef, useState } from 'react'
import { announcementColor } from './board-announcement.js'

export function RemovedAnnouncement({ row, title, canEdit, kind, saveNote }) {
  const [sending, setSending] = useState(false)
  const titleId = useId()
  const section = useRef(null)
  const restore = useRef(null)
  const { key, value, rev, incomplete } = row
  const disabled = !canEdit || incomplete || !Number.isSafeInteger(rev)

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const target = restore.current?.disabled ? section.current : restore.current
      target?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  async function reattach() {
    setSending(true)
    try {
      await saveNote(key.announcement_id, { text: value.text, rawColor: value.color, rawRotation: value.rotation, rev })
    } finally {
      setSending(false)
    }
  }

  return <section className="ppt-board-editor__restore" ref={section} tabIndex={-1} aria-labelledby={titleId} data-history-destination>
    <h3 id={titleId}>{title}</h3>
    <p data-board-color={announcementColor(value.color)}>{value.text}</p>
    <button className="ppt-button ppt-board-btn ppt-button--primary" type="button" ref={restore}
      disabled={disabled || sending} onClick={reattach}>重新貼回</button>
    {(kind === 'addRejected' || kind === 'saveRejected') && <p role="alert">公告沒有存</p>}
  </section>
}
