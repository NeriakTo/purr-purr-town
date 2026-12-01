import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { readDeliveryIssues } from '../attention/delivery-issues.js'
import { openQueueDatabase, saveLocalLogin, saveNeedsAttention } from '../storage/queue-storage.js'

test.each([
  ['comment.save', 'COMMENT_LOCKED', '評語', '這一欄已鎖定，沒有存'],
  ['comment.set_lock', 'STALE_STATE', '評語鎖定', '評語有更新，請回評語助手確認'],
  ['comment.request_generation', 'STALE_STATE', '產生評語', '評語有更新，請回評語助手確認'],
])('%s 拒收只顯示操作與一般摘要', async (type, code, operation, reason) => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    const scope = { accountId: '測試帳號', classId: '測試班' }
    await saveLocalLogin(db, { accountId: scope.accountId })
    await saveNeedsAttention(db, scope, {
      ...scope, op_id: '測試操作', type, payload: { student_id: '測試01', comment: '測試私有內容' },
    }, { code })
    const issues = await readDeliveryIssues(db, scope)
    expect(issues).toMatchObject([{ operation, reason }])
    expect(JSON.stringify(issues)).not.toContain('測試私有內容')
  } finally {
    db.close()
  }
})
