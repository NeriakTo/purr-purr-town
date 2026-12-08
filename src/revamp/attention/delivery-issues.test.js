import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { openQueueDatabase, saveLocalLogin, saveNeedsAttention } from '../storage/queue-storage.js'
import { deliveryIssue, readDeliveryIssues } from './delivery-issues.js'

it('座位表同格拒收說明學生與物件不能同格', () => {
  const operation = {
    type: 'seating.save', payload: { seats: { '0_0': 'student' }, objects: { '0_0': 'door' } },
  }
  expect(deliveryIssue(operation, 'INVALID_PAYLOAD').reason).toBe('同一格不能同時放學生和物件')
  operation.payload.objects = { '0_1': 'door' }
  expect(deliveryIssue(operation, 'INVALID_PAYLOAD').reason).toBe('系統無法處理這筆紀錄')
})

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

it.each([
  ['class.update_info', {}, '村莊基本資訊'],
  ['job.save', {}, '職務設定'],
  ['job.retire', {}, '停用職務'],
  ['job.set_assignees', {}, '指派村民'],
  ['payroll.run', {}, '發放薪資'],
  ['setting.set', { key: 'taskTypes' }, '任務類型'],
  ['setting.set', { key: 'semesterPeriods' }, '學期區間'],
])('%s %j 過期時引導回村莊設定', async (type, payload, operation) => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    const scope = { accountId: '測試帳號', classId: '測試班級' }
    await saveLocalLogin(db, { accountId: scope.accountId })
    await saveNeedsAttention(db, scope, { ...scope, op_id: '測試操作', type, payload }, { code: 'STALE_STATE' })
    expect(await readDeliveryIssues(db, scope)).toMatchObject([
      { operation, reason: '設定資料有更新，請回村莊設定確認' },
    ])
  } finally {
    db.close()
  }
})

it.each([
  ['product.save', {}, '商品列表'], ['product.retire', {}, '停用商品'],
  ['rule.save', {}, '規則名稱'], ['rule.retire', {}, '停用規則'],
  ['setting.set', { key: 'ruleCategories' }, '類別管理'], ['setting.set', { key: 'shopMeta' }, '商店資訊'],
  ['setting.set', { key: 'currency' }, '貨幣設定'], ['setting.set', { key: 'currentSemester' }, '當前學期'],
  ['setting.set', { key: 'agentLimits' }, '語音助手（小野）自動操作上限'], ['setting.set', { key: 'correctionOverdueGraceDays' }, '逾期寬限天數'],
])('第二批村莊設定 %s %j 的過期原因及名稱', async (type, payload, operation) => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    const scope = { accountId: '測試帳號', classId: '測試班級' }
    await saveLocalLogin(db, { accountId: scope.accountId })
    await saveNeedsAttention(db, scope, { ...scope, op_id: '測試操作', type, payload }, { code: 'STALE_STATE' })
    expect(await readDeliveryIssues(db, scope)).toMatchObject([
      { operation, reason: '設定資料有更新，請回村莊設定確認' },
    ])
  } finally {
    db.close()
  }
})

it('座位表存檔的版本拒收引導回座位表', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    const scope = { accountId: '測試帳號', classId: '測試班級' }
    await saveLocalLogin(db, { accountId: scope.accountId })
    await saveNeedsAttention(db, scope, { ...scope, op_id: '測試操作', type: 'seating.save' }, { code: 'STALE_STATE' })
    expect(await readDeliveryIssues(db, scope)).toMatchObject([
      { operation: '座位表存檔', reason: '座位表有更新，請回座位表確認' },
    ])
  } finally {
    db.close()
  }
})
