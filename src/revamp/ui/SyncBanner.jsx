import './ui.css'

// 最上方橫幅的一條。內容由 status/sync-rules.js 的 bannerContent 或 syncBanners 給；
// 按鈕的動作交給呼叫端（onAction(動作代號, 按鈕元件)）。
export default function SyncBanner({ banner, onAction }) {
  return (
    <div className="ppt-banner" data-banner={banner.kind} role="status">
      <span className="ppt-banner__glyph" aria-hidden="true">!</span>
      <strong className="ppt-banner__title">{banner.title}</strong>
      {banner.detail && <span className="ppt-banner__detail">{banner.detail}</span>}
      {banner.extra && <strong className="ppt-banner__extra">{banner.extra}</strong>}
      {banner.note && <span className="ppt-banner__note">{banner.note}</span>}
      {banner.actions.map(action => (
        <button
          key={action.id}
          type="button"
          className="ppt-button ppt-banner__action"
          disabled={action.disabled}
          onClick={event => onAction(action.id, event.currentTarget)}
        >
          {action.label}
        </button>
      ))}
    </div>
  )
}
