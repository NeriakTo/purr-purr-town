import { StorageError } from '../storage/queue-storage.js'
import { enqueueOverview, estimateStatusDeduction, sameVersion } from '../task-overview/task-overview-write.js'
import { findTask } from '../task-overview/task-overview-data.js'
import { historyDay, historyPlan, sameHistoryBasis } from './history-model.js'

export const staleHistory = () => new StorageError('HISTORY_STALE', '已有較新的紀錄')
export const HISTORY_CHANGED = '已有較新的紀錄，請核對目前狀態。'

function statusItem(card, person, status) {
  return { type: 'submission.set_status', input: { task_id: card.id, student_id: person.id, status } }
}

export function checkHistoryTask(data, card) {
  const current = findTask(data, card.id)
  if (!current || current.voided || current.due >= historyDay() || !sameVersion(current.version, card.version)) {
    throw staleHistory()
  }
  return current
}

export function checkHistoryPerson(card, person, expect) {
  const current = card.people.find(candidate => candidate.id === person.id)
  if (!sameHistoryBasis(current, person) || !sameVersion(current.version, expect)) throw staleHistory()
  return current
}

export async function changeHistoryStatus(context, card, people, status) {
  const plan = historyPlan(people, status)
  if (!plan.allowed.length) return { kind: 'empty', plan }
  let estimates
  const result = await enqueueOverview(context, plan.allowed.map(person => statusItem(card, person, status)),
    (data, operations) => {
      const current = checkHistoryTask(data, card)
      estimates = plan.allowed.map((person, index) => {
        const row = checkHistoryPerson(current, person, operations[index].expect)
        return estimateStatusDeduction(data, row, status)
      })
    })
  return { ...result, plan, estimates }
}
