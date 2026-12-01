import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, it } from 'vitest'
import { readDeliveryIssues } from '../attention/delivery-issues.js'
import { openQueueDatabase, saveLocalLogin, saveNeedsAttention } from '../storage/queue-storage.js'

it.each([
  ['legacy_effect.resolve', 'TX_NOT_REVERSIBLE', '這是舊版留下的紀錄', '這一筆扣分現在不能連結，請重新選擇。'],
  ['submission.set_status', 'LEGACY_EFFECT_UNRESOLVED', '作業點收', '這筆作業有尚未處理的舊扣分。'],
])('%s 的 %s 異常顯示白話', async (type, code, operation, reason) => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  const scope = { accountId: 'account', classId: 'class' }
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    await saveNeedsAttention(db, scope, { ...scope, op_id: 'operation', type }, { code })
    expect(await readDeliveryIssues(db, scope)).toMatchObject([{ operation, reason }])
  } finally {
    db.close()
  }
})
