import { serializeEntityKey } from '../storage/queue-storage.js'
import { CANCEL_ALREADY_SETTLED, requiresCancellation } from '../sender/cancellation.js'
import { quickTagsSave } from '../comments/comment-quick-tags.js'
import { isAvatarUpdate } from '../avatar/roster-avatars.js'

const isolated = reason => reason === CANCEL_ALREADY_SETTLED || requiresCancellation(reason)
export const compareAttentionOrder = (left, right) => left.operation.client_seq - right.operation.client_seq

export function canReapply(record) {
  const { code, current, operation, reason } = record
  return !isolated(reason) && code === 'STALE_STATE' && operation.type !== 'submission.propose' &&
    operation.type !== quickTagsSave && !isAvatarUpdate(operation) && operation.type !== 'seating.save' &&
    (operation.type !== 'task.update' || (current?.value && current.value.voided !== true)) &&
    Boolean(operation.expect) && Number.isInteger(current?.rev) && current.rev >= 0 &&
    !Object.hasOwn(current, 'proposal') && !Object.hasOwn(current, 'items')
}

function subjectKey(type, subject) {
  if (subject == null) return undefined
  try {
    if (typeof subject === 'string') return JSON.stringify([type, subject])
    return JSON.stringify([type, subject.entity, serializeEntityKey(subject.key)])
  } catch {
    return undefined
  }
}

export async function describeAttention(records, describeTargets) {
  return Promise.all(records.map(async record => {
    if (isolated(record.reason)) return { record, description: undefined }
    const failed = { record, description: undefined, describeFailed: true }
    try {
      const description = await describeTargets(record.operation)
      const subject = description?.subject
      const key = subjectKey(record.operation.type, subject)
      return subject != null && key === undefined ? failed : { record, description, key }
    } catch {
      return failed
    }
  }))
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

  for (const [index, { record, key, describeFailed }] of sorted.entries()) {
    if (isolated(record.reason) || describeFailed || isAvatarUpdate(record.operation)) continue
    const { operation, op_id: opId } = record
    const predecessor = previous.get(operation.expect?.after_op)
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
    const { record: latest, description, describeFailed } = entries.at(-1)
    const actions = requiresCancellation(latest.reason) ? ['retry_cancellation'] : ['acknowledge']
    if (canReapply(latest) && description?.expectTarget) actions.push('reapply')
    const group = { members, latest, count: members.length, actions }
    if (describeFailed) group.describeFailed = true
    return group
  })
}
