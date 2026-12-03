import { AVATAR_KEYS } from '../avatar/catalog.js'
import { occupiedAvatarKeys } from '../avatar/roster-avatars.js'
import { listConfirmedRowsInTransaction } from '../data/confirmed-data.js'
import { projectRows } from '../data/predicted-data.js'
import { createOperation, projectors } from '../ops/index.js'
import { listOperationsInTransaction } from '../storage/queue-storage.js'

export function addVillagerWithAvatar(db, scope, input, options) {
  return createOperation(db, scope, 'student.add', input, {
    ...options,
    async followUpInTransaction(tx, scope, { student_id }) {
      const [confirmed, queue] = await Promise.all([
        listConfirmedRowsInTransaction(tx, scope),
        listOperationsInTransaction(tx, scope),
      ])
      const { rows } = projectRows(confirmed, queue, projectors)
      const students = rows.filter(row => row.entity === 'student')
      const occupied = occupiedAvatarKeys(students)
      // 首筆尚未寫入。50 個不同且已占用的鍵，代表下一位至少是第 51 人。
      const available = occupied.size === AVATAR_KEYS.length ? AVATAR_KEYS : AVATAR_KEYS.filter(key => !occupied.has(key))
      const key = available[Math.floor(Math.random() * available.length)]
      return { type: 'student.update_profile', input: { student_id, avatar: 'v2:' + key } }
    },
  })
}
