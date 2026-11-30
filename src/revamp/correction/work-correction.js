import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { createCorrectionBatch, hideCorrectionBatch, restoreCorrectionBatch } from './correction-results.js'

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

export const correctionSendError = result => ({
  correction_open: '這位學生已有一輪訂正。',
  correction_not_open: '訂正狀態已更新。',
  invalid_input: result.field === 'due_on' ? '請輸入有效日期。' : '備註格式有誤。',
}[result.kind] ?? '送出失敗，請再試一次。')
