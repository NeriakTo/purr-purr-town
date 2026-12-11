import { CANCEL_ALREADY_SETTLED } from '../sender/cancellation.js'
import { RETIRED_STUDENT_PROPOSAL } from '../sender/sender-storage.js'
import {
  getLocalLoginInTransaction, listNeedsAttentionInTransaction, listOperationsInTransaction, runStorageTransaction,
} from '../storage/queue-storage.js'
import { compareAttentionOrder } from './groups.js'
import { correctionRoundActions } from '../ops/correction.definitions.js'
import { isAvatarUpdate } from '../avatar/roster-avatars.js'

const reasons = {
  RELAY_FORBIDDEN: '轉送服務未開放',
  CLASS_FORBIDDEN: '目前無法存取這個班級',
  ORIGIN_FORBIDDEN: '網站設定不允許送出',
  COMMENT_LOCKED: '這一欄已鎖定，沒有存',
  STALE_STATE: '已有較新的紀錄，可到學生護照修改',
  NOT_FOUND: '找不到原資料',
  ENTITY_INACTIVE: '這筆資料已停用',
  CLASS_ARCHIVED: '班級已封存',
  INSUFFICIENT_BALANCE: '點數不足',
  OUT_OF_STOCK: '商品已售完',
  PRICE_CHANGED: '商品價格已變更',
  ITEM_ALREADY_USED: '道具已使用',
  UNDO_CONFLICT: '原紀錄已變更，無法復原',
  TX_ALREADY_REVERSED: '原交易已沖回',
  TX_NOT_REVERSIBLE: '這一筆扣分現在不能連結，請重新選擇。',
  LEGACY_EFFECT_UNRESOLVED: '這筆作業有尚未處理的舊扣分。',
  CONFIRMATION_NOT_PENDING: '這筆已經處理，請查看目前的紀錄',
}

const operations = {
  ...correctionRoundActions,
  'task.update': '編輯',
  'submission.set_status': '作業點收',
  'legacy_effect.resolve': '這是舊版留下的紀錄',
  'submission.propose': '作業點收',
  'confirmation.confirm': '班級操作',
  'confirmation.reject': '班級操作',
  'op.undo': '復原操作',
  'points.adjust': '調整點數',
  'shop.purchase': '購買商品',
  'inventory.use': '使用道具',
  'group.assign_students': '小隊分配',
  'group.save': '小隊名稱與組長',
  'seating.save': '座位表存檔',
  'comment.save': '評語',
  'comment_assessment.save': '評語',
  'comment_quick_tags.save': '快速標籤',
  'comment.set_lock': '評語鎖定',
  'comment.request_generation': '產生評語',
}

const villageSettings = {
  'class.update_info': '村莊基本資訊',
  'job.save': '職務設定',
  'job.retire': '停用職務',
  'job.set_assignees': '指派村民',
  'payroll.run': '發放薪資',
  'product.save': '商品列表',
  'product.retire': '停用商品',
  'rule.save': '規則名稱',
  'rule.retire': '停用規則',
}
const villageSettingKeys = {
  taskTypes: '任務類型', subjects: '科目', semesterPeriods: '學期區間', ruleCategories: '類別管理',
  shopMeta: '商店資訊', currency: '貨幣設定', agentLimits: '語音助手（小野）自動操作上限',
  correctionOverdueGraceDays: '逾期寬限天數', currentSemester: '當前學期',
}

export function isSeatingOverlapRejection(operation, code) {
  if (code !== 'INVALID_PAYLOAD' || operation.type !== 'seating.save') return false
  const { seats, objects } = operation.payload ?? {}
  return Boolean(seats && objects && Object.keys(seats).some(position => Object.hasOwn(objects, position)))
}

export function deliveryIssue(operation, code, fallback = '系統無法處理這筆紀錄') {
  const { student_id, task_id, title } = operation.payload ?? {}
  const staleSquad = code === 'STALE_STATE' && (operation.type === 'group.assign_students' || operation.type === 'group.save')
  const names = operation.type === 'setting.set' ? villageSettingKeys : villageSettings
  const nameKey = operation.type === 'setting.set' ? operation.payload?.key : operation.type
  const settingName = Object.hasOwn(names, nameKey) ? names[nameKey] : null
  const staleSetting = code === 'STALE_STATE' && settingName
  return {
    opId: operation.op_id, studentId: student_id, taskId: task_id,
    operation: isAvatarUpdate(operation) ? '頭像' :
      operation.type === 'class.set_status' ? (operation.payload.status === 'archived' ? '封存這個班' : '取消封存') : settingName ?? (Object.hasOwn(operations, operation.type) ? operations[operation.type] :
      (typeof title === 'string' ? title : '班級操作')),
    reason: code === 'STALE_STATE' && Object.hasOwn(correctionRoundActions, operation.type) ? '訂正狀態已更新。' :
      code === 'STALE_STATE' && operation.type === 'class.set_status' ? '班級狀態已更新，請重新確認' :
      code === 'STALE_STATE' && operation.type === 'task.update' ? '已有較新的紀錄' :
      code === 'STALE_STATE' && operation.type === 'seating.save' ? '座位表有更新，請回座位表確認' :
      isSeatingOverlapRejection(operation, code) ? '同一格不能同時放學生和物件' :
      code === 'STALE_STATE' && operation.type.startsWith('comment.') ? '評語有更新，請回評語助手確認' :
      staleSquad ? '小隊資料有更新，請回小隊管理確認' :
      staleSetting ? '設定資料有更新，請回村莊設定確認' : Object.hasOwn(reasons, code) ? reasons[code] : fallback,
  }
}

const blocked = new Set(['RELAY_FORBIDDEN', 'CLASS_FORBIDDEN', 'ORIGIN_FORBIDDEN', 'BAD_ENVELOPE', 'ROUTE_NOT_ALLOWED'])

export function readDeliveryIssues(db, scope) {
  return runStorageTransaction(db, ['localLogin', 'queuedOps', 'needsAttention'], 'readonly', async tx => {
    if ((await getLocalLoginInTransaction(tx))?.accountId !== scope.accountId) return []
    const [pending, history] = await Promise.all([
      listOperationsInTransaction(tx, scope), listNeedsAttentionInTransaction(tx, scope),
    ])
    const head = pending[0]
    const code = head?.status === 'cancelling' ? head.cancelCode : head?.lastCode
    return [
      ...(blocked.has(code) ? [deliveryIssue(head, code, '系統無法確認是否已復原')] : []),
      ...history.filter(record => record.reason !== CANCEL_ALREADY_SETTLED && record.reason !== RETIRED_STUDENT_PROPOSAL &&
        record.operation.type !== 'submission.propose').sort(compareAttentionOrder)
        .map(record => deliveryIssue(record.operation, record.code)),
    ]
  })
}
