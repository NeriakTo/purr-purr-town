import { classWriteMessages } from '../data/class-write-policy.js'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { createCorrectionBatch, hideCorrectionBatch, restoreCorrectionBatch, restoreRemoteRedo } from './correction-results.js'
import { lookupPassportCorrectionReceipt } from '../passport/passport-data.js'

export function isCurrentCorrectionClass(db, scope) {
  const current = appStore.getState()
  return Boolean(db && scope && current.db === db && current.scope === scope && current.login?.accountId === scope.accountId)
}

export async function sendCorrectionBatch(db, scope, items, title) {
  const runtime = getSyncRuntime()
  const isCurrent = () => isCurrentCorrectionClass(db, scope)
  if (!isCurrent()) return { kind: 'stale' }
  try {
    const result = await createCorrectionBatch(db, scope, items, title, runtime?.operationOptions, isCurrent)
    if (result.kind === 'created') {
      appStore.notifyDataChanged()
      runtime?.wake()
    }
    return result
  } catch {
    return { kind: 'storage_error' }
  }
}

export async function undoCorrectionResult(db, scope, id) {
  const runtime = getSyncRuntime()
  const result = await restoreCorrectionBatch(db, scope, id, runtime?.operationOptions,
    () => isCurrentCorrectionClass(db, scope))
  if (result === 'updated') runtime?.wake()
  appStore.notifyDataChanged()
  return result
}

export async function closeCorrectionResult(db, scope, id) {
  await hideCorrectionBatch(db, scope, id)
  appStore.notifyDataChanged()
}

export async function undoHistoricalRedo(db, scope, evidence, title) {
  if (evidence.local) return undoCorrectionResult(db, scope, evidence.operation.op_id)
  const isCurrent = () => isCurrentCorrectionClass(db, scope)
  const receipt = evidence.receipt ?? await lookupPassportCorrectionReceipt(db, scope, evidence.operation.op_id)
  if (!isCurrent()) return 'stale'
  const runtime = getSyncRuntime()
  const result = await restoreRemoteRedo(db, scope, {
    operation: evidence.operation, original: { kind: 'committed', receipt },
  }, title, runtime?.operationOptions, isCurrent)
  if (result === 'updated') {
    runtime?.wake()
    appStore.notifyDataChanged()
  }
  return result
}

export const correctionSendError = result => classWriteMessages[result.code] ?? ({
  stale: '訂正狀態已更新。',
  correction_open: '這位學生已有一輪訂正。',
  correction_not_open: '訂正狀態已更新。',
  correction_submission_ineligible: '訂正狀態已更新。',
  invalid_input: ['due_on', 'next_due_on'].includes(result.field) ? '請輸入有效日期。' : '備註格式有誤。',
}[result.kind] ?? '送出失敗，請再試一次。')
