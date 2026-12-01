import { nextDay, taskName } from '../today/today-model.js'

const names = new Intl.Collator('zh-Hant-TW')
const compare = (left, right) => left < right ? -1 : Number(left > right)

function isCalendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function buildProjection(rows, today) {
  const next = nextDay(today)
  const active = []
  for (const { entity, key, value } of rows) {
    if (entity !== 'task' || !key?.task_id || !value || value.voided === true) continue
    const { due_on: due, published_on: published } = value
    if (!isCalendarDay(due) || due < next) continue
    const [, month, day] = due.split('-')
    active.push({
      id: key.task_id, due, dueLabel: Number(month) + '/' + Number(day), title: taskName(value),
      published: typeof published === 'string' ? published : '',
    })
  }
  active.sort((left, right) => compare(left.due, right.due) || compare(left.published, right.published) ||
    names.compare(left.title, right.title) || compare(left.id, right.id))
  return {
    tomorrow: active.filter(item => item.due === next),
    later: active.filter(item => item.due > next),
  }
}
