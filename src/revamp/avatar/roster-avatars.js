import { occupiesRoster } from '../ops/roster.definitions.js'
import { parseAvatarKey } from './catalog.js'

export function isAvatarUpdate(operation) {
  return operation?.type === 'student.update_profile' && Object.hasOwn(operation.payload, 'avatar')
}

export function occupiedAvatarKeys(students, studentId) {
  return new Set(students.flatMap(({ key, value, incomplete }) => {
    if (incomplete || key.student_id === studentId || !occupiesRoster(value)) return []
    const avatar = parseAvatarKey(value.avatar)
    return avatar ? [avatar] : []
  }))
}
