import { appStore } from '../../app/app-store.js'
import { applyReceiptInTransaction, RECEIPT_APPLY_STORES } from '../../data/confirmed-data.js'
import { getDraft, runStorageTransaction } from '../../storage/queue-storage.js'

export const name = 'taskOverview'

export function create() {
  return Object.freeze({
    async readRestoreIntents(scope) {
      const db = await appStore.whenDatabaseReady()
      return getDraft(db, scope, 'task-overview-restore')
    },
    async applyReceipt(scope, receipt) {
      const db = await appStore.whenDatabaseReady()
      await runStorageTransaction(db, RECEIPT_APPLY_STORES, 'readwrite', tx =>
        applyReceiptInTransaction(tx, scope, receipt))
      appStore.notifyDataChanged()
    },
  })
}
