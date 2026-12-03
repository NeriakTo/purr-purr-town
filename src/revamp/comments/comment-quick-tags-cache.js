import { getAccountSettingInTransaction, saveAccountSettingInTransaction } from '../storage/queue-storage.js'
import { validQuickTags } from './comment-quick-tags.js'

export const quickTagsSetting = 'commentQuickTags'

export function validQuickTagsRow(row) {
  return Boolean(row && validQuickTags(row.subject, row.tags) && Number.isSafeInteger(row.rev) &&
    row.rev > 0 && typeof row.last_op_id === 'string' && row.last_op_id.length)
}

export function validQuickTagsSnapshot(rows) {
  return Array.isArray(rows) && Array.from(rows).every(validQuickTagsRow) &&
    new Set(rows.map(row => row.subject)).size === rows.length
}

export async function mergeQuickTagsInTransaction(tx, accountId, incoming) {
  const stored = await getAccountSettingInTransaction(tx, accountId, quickTagsSetting)
  const bySubject = new Map(stored?.map(row => [row.subject, row]))
  let changed = stored === undefined
  for (const row of incoming) {
    if (row.rev > (bySubject.get(row.subject)?.rev ?? 0)) {
      bySubject.set(row.subject, row)
      changed = true
    }
  }
  if (changed) await saveAccountSettingInTransaction(tx, accountId, quickTagsSetting, [...bySubject.values()])
}
