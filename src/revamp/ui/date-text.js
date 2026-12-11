export function shownDate(value) {
  if (value == null) return ''
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.replaceAll('-', '/') : value
}

const timestamp = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const isoTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/

export function shownDateTime(value) {
  const time = typeof value === 'string' && isoTime.test(value) ? Date.parse(value) : value
  return Number.isFinite(time) && Number.isFinite(new Date(time).valueOf())
    ? timestamp.format(time).replaceAll('-', '/')
    : ''
}

export function readDateText(text) {
  const normalized = text.normalize('NFKC').trim()
  if (!normalized) return { kind: 'empty' }

  const separated = /^(\d{4})([/\-])(\d{1,2})\2(\d{1,2})$/.exec(normalized)
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(normalized)
  if (!separated && !compact) return { kind: 'invalid' }

  const [year, month, day] = separated
    ? [separated[1], separated[3], separated[4]]
    : compact.slice(1)
  const value = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-')
  const date = new Date(`${value}T00:00:00Z`)
  if (year === '0000' || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return { kind: 'invalid' }
  }
  return { kind: 'date', value }
}
