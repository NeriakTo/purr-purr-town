import { listOperations } from '../storage/queue-storage.js'
import { dutyJobTarget } from './board-duty-job.js'

export function sameBoardScope(scope, candidate) {
  return candidate?.accountId === scope.accountId && candidate.classId === scope.classId
}

export function boardTarget(type, payload) {
  if (type === 'duty.set' || type === 'duty.pay') return JSON.stringify(['duty', payload.date])
  if (type === 'announcement.save' || type === 'announcement.remove') {
    return JSON.stringify(['announcement', payload.announcement_id ?? null])
  }
  return dutyJobTarget(type, payload)
}

const writing = new Set()

export function createBoardWriter({ db, scope, isCurrent, create, options, committed }) {
  return async (type, payload, validate) => {
    const target = boardTarget(type, payload)
    const lock = JSON.stringify([scope.accountId, scope.classId, target])
    if (writing.has(lock) || !isCurrent()) return
    writing.add(lock)
    try {
      const operations = await listOperations(db, scope)
      if (!isCurrent() || operations.some(item => boardTarget(item.type, item.payload) === target)) return
      if (validate && (!(await validate()) || !isCurrent())) return
      const result = await create(db, scope, type, payload, options)
      if (result.kind === 'created') committed?.(result.operation)
      return result
    } finally {
      writing.delete(lock)
    }
  }
}
