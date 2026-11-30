import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { openQueueDatabase, saveLocalLogin, saveNeedsAttention } from '../storage/queue-storage.js'
import { readDeliveryIssues } from './delivery-issues.js'

it.each([
  ['group.assign_students', '小隊分配'],
  ['group.save', '小隊名稱與組長'],
  ['points.adjust', '調整點數'],
])('%s 的異常詳情寫出操作及過期處理去處', async (type, operation) => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    const scope = { accountId: '測試帳號', classId: '測試班級' }
    await saveLocalLogin(db, { accountId: scope.accountId })
    await saveNeedsAttention(db, scope, { ...scope, op_id: '測試操作', type }, { code: 'STALE_STATE' })
    const reason = type.startsWith('group.') ? '小隊資料有更新，請回小隊管理確認' : '已有較新的紀錄，可到學生護照修改'
    expect(await readDeliveryIssues(db, scope)).toMatchObject([{ operation, reason }])
  } finally {
    db.close()
  }
})
