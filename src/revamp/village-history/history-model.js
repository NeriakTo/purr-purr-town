import { formatDeviceDate, machineDate } from '../map/today.js'

export function historyDay(date = new Date()) {
  return machineDate(formatDeviceDate(date))
}

export function historyCards(overview, today) {
  return overview.active.filter(card => card.due < today)
    .map(card => ({ ...card, exportable: Boolean(card.version && card.exportable) }))
    .sort((a, b) => Number(!a.remaining) - Number(!b.remaining) || b.due.localeCompare(a.due))
}

export function filterHistory(cards, { search = '', start = '', end = '', type = '' }) {
  if (start && end && start > end) return []
  const term = search.trim().toLocaleLowerCase()
  return cards.filter(card => card.title.toLocaleLowerCase().includes(term) &&
    (!start || card.due >= start) && (!end || card.due <= end) && (!type || card.type === type))
}

export function historyPeriod(count, { start, end }) {
  if (start && end) return `${start}到${end}截止的作業，共${count}份`
  if (start) return `${start}起截止的作業，共${count}份`
  if (end) return `截至${end}的作業，共${count}份`
  return `共${count}份作業`
}
