import { syncIndicator } from '../status/sync-rules.js'
import './ui.css'

// 頁首同步指示：一次只顯示一種，按了開「連線與待送」。
export default function SyncIndicator({ summary, onOpen }) {
  const { kind, glyph, label } = syncIndicator(summary)
  return (
    <button
      type="button"
      className={`ppt-sync ppt-sync--${kind}`}
      data-sync-kind={kind}
      aria-haspopup="dialog"
      onClick={event => onOpen(event.currentTarget)}
    >
      <span className="ppt-sync__glyph" aria-hidden="true">{glyph}</span>
      <span>{label}</span>
    </button>
  )
}
