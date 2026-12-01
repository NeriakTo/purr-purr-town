import { formatDeviceDate, machineDate } from '../map/today.js'
import { taipeiDate } from '../passport/passbook-model.js'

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

export function historyPlan(people, status) {
  const allowed = []
  const restricted = []
  const unavailable = []
  for (const person of people) {
    if (person.status === status) continue
    if (!person.version || person.blocked) unavailable.push(person)
    else if (person.restricted && status !== 'makeup') restricted.push(person)
    else allowed.push(person)
  }
  return { allowed, restricted, unavailable }
}

export function sameHistoryBasis(current, before) {
  return Boolean(current?.version && before.version && current.version.rev === before.version.rev &&
    current.version.after_op === before.version.after_op && current.status === before.status &&
    current.proposal === before.proposal && current.proposalVersion === before.proposalVersion &&
    current.restricted === before.restricted)
}

export function historyCandidates(effect, published, all) {
  return (effect?.candidates ?? []).filter(candidate => {
    const day = taipeiDate(candidate.effective_at)
    return day && published && day >= published && Number.isFinite(candidate.effective_amount) &&
      candidate.effective_amount < 0 && (all || candidate.default_listed)
  }).sort((a, b) => Number(Boolean(b.suggested)) - Number(Boolean(a.suggested)))
}
