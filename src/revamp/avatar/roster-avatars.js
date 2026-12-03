import { occupiesRoster } from '../ops/roster.definitions.js'
import { parseAvatarKey } from './catalog.js'

export function occupiedAvatarKeys(students, studentId) {
  return new Set(students.flatMap(({ key, value, incomplete }) => {
    if (incomplete || key.student_id === studentId || !occupiesRoster(value)) return []
    const avatar = parseAvatarKey(value.avatar)
    return avatar ? [avatar] : []
  }))
}
