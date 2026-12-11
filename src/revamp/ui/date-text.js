export const shownDate = iso => iso.replaceAll('-', '/')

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
