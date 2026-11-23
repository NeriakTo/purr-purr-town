import { serializeEntityKey } from '../storage/queue-storage.js'
import {
  CANCEL_ALREADY_SETTLED, CANCEL_CLASS_FORBIDDEN, CANCEL_REQUEST_REJECTED,
} from '../sender/cancellation.js'

export const requiresCancellation = reason =>
  reason === CANCEL_CLASS_FORBIDDEN || reason === CANCEL_REQUEST_REJECTED

const isolated = reason => reason === CANCEL_ALREADY_SETTLED || requiresCancellation(reason)
export const compareAttentionOrder = (left, right) => left.operation.client_seq - right.operation.client_seq

export function canReapply(record) {
  const { code, current, operation, reason } = record
  return !isolated(reason) && code === 'STALE_STATE' && operation.type !== 'submission.propose' &&
    Boolean(operation.expect) && Number.isInteger(current?.rev) && current.rev >= 0 &&
    !Object.hasOwn(current, 'proposal') && !Object.hasOwn(current, 'items')
}

function subjectKey(type, subject) {
  if (subject == null) return undefined
  if (typeof subject === 'string') return JSON.stringify([type, subject])
  return JSON.stringify([type, subject.entity, serializeEntityKey(subject.key)])
}

export async function describeAttention(records, describeTargets) {
  return Promise.all(records.map(async record => ({
    record,
    description: isolated(record.reason) ? undefined : await describeTargets(record.operation),
  })))
}

// 版本前置與同目標是兩種可相連的關係，合併後仍依操作排序號呈現。
export function groupAttention(described) {
  const sorted = [...described].sort((a, b) => compareAttentionOrder(a.record, b.record))
  const previous = new Map()
  const subjects = new Map()
  const parents = sorted.map((_, index) => index)

  function root(index) {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]]
      index = parents[index]
    }
    return index
  }

  for (const [index, { record, description }] of sorted.entries()) {
    if (isolated(record.reason)) continue
    const { operation, op_id: opId } = record
    const predecessor = previous.get(operation.expect?.after_op)
    const key = subjectKey(operation.type, description?.subject)
    const sameSubject = subjects.get(key)
    if (predecessor !== undefined) parents[index] = root(predecessor)
    if (sameSubject !== undefined) parents[root(index)] = root(sameSubject)
    previous.set(opId, index)
    if (key !== undefined) subjects.set(key, index)
  }

  const groups = new Map()
  for (const [index, entry] of sorted.entries()) {
    const key = root(index)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(entry)
  }
  return [...groups.values()].map(entries => {
    const members = entries.map(({ record }) => record)
    const { record: latest, description } = entries.at(-1)
    const actions = requiresCancellation(latest.reason) ? ['retry_cancellation'] : ['acknowledge']
    if (canReapply(latest) && description?.expectTarget) actions.push('reapply')
    return { members, latest, count: members.length, actions }
  })
}
