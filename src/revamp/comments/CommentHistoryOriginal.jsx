import { useCallback, useState } from 'react'
import { originalValue } from './comment-destination.js'

const prefix = '小野修改前：'

export default function CommentHistoryOriginal({ originals, field, label }) {
  const [expanded, setExpanded] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const value = originalValue(originals?.get(field))
  const measure = useCallback(node => {
    if (!node || !label) return
    const row = node.parentElement
    const update = () => {
      if (row.clientWidth) setTruncated(value.includes('\n') || node.scrollWidth > row.clientWidth)
    }
    const observer = new ResizeObserver(update)
    observer.observe(row)
    update()
    return () => observer.disconnect()
  }, [label, value])
  if (!originals?.has(field)) return null
  if (!label) return <div className="ppt-history-original">{prefix}{value}</div>
  const verb = expanded ? '收合' : '展開'
  const toggle = (expanded || truncated) && <button type="button"
    className="ppt-look-pill ppt-look-pill--gray ppt-comments__original-toggle"
    aria-label={verb + '小野修改前的' + label} aria-expanded={expanded}
    onClick={() => setExpanded(!expanded)}>{verb}</button>
  return <div className="ppt-history-original ppt-comments__original">
    <div className="ppt-comments__original-row">
      <span className="ppt-comments__original-summary" ref={expanded ? undefined : measure}>{prefix}{!expanded && value}</span>
      {toggle}
    </div>
    {expanded && <div data-comment-history-full>{value}</div>}
  </div>
}
