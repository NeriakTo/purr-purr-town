export function SettingsHistoryOriginal({ destination, row = false }) {
  return destination?.originalText ? <p className={row ? 'ppt-history-original ppt-settings__row-message' : 'ppt-history-original'}>
    {destination.originalText}
  </p> : null
}
