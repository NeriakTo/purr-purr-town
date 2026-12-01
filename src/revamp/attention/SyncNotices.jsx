import { useAppState } from '../app/use-app.js'
import { syncBanners, syncIndicator } from '../status/sync-rules.js'
import SyncBanner from '../ui/SyncBanner.jsx'
import './sync-notices.css'

export function ConnectionIndicator({ summary, onOpenConnection }) {
  if (!summary) return null
  const { kind, glyph, label } = syncIndicator(summary)
  return <button type="button" className="ppt-waiting-connection" data-sync-kind={kind} aria-haspopup="dialog"
    onClick={event => onOpenConnection?.(event.currentTarget)}>
    <span aria-hidden="true">{glyph}</span> {label}
  </button>
}

export default function SyncNotices({ summary, onOpenConnection }) {
  const { reloginAction } = useAppState()
  if (!summary) return null
  const [banner] = syncBanners(summary, summary.checkedAt)
  if (!banner) return null

  return <SyncBanner key={banner.kind} banner={banner} onAction={(action, opener) => {
    if (action === 'relogin') reloginAction(opener)
    else onOpenConnection(opener)
  }} />
}
