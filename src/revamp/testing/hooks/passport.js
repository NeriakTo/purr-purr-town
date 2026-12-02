import { createElement } from 'react'
import { appStore } from '../../app/app-store.js'
import { getSyncRuntime } from '../../app/sync-runtime-browser.js'
import { showDay } from '../../journal/viewed-day.js'
import { openVillagerPassport } from '../../passport/open-passport.js'
import { storeClassRead } from '../../read/read-storage.js'
import { requestCancellation } from '../../sender/cancellation.js'
import {
  getLocalLogin, listNeedsAttention, listOperations, runStorageTransaction, saveClassStateInTransaction, saveLocalLogin, saveNeedsAttention,
} from '../../storage/queue-storage.js'

export const name = 'passport'

export function create() {
  return {
    async load({ rows, effects = [], operations = [], transactions = [], seq = 1, token }) {
      const { db, scope } = appStore.getState()
      if (token) {
        await saveLocalLogin(db, { ...await getLocalLogin(db), token })
        appStore.notifyDataChanged()
      }
      await storeClassRead(db, scope, {
        rows, legacy_effects: effects, operations, transactions, payroll: [], agent_batches: [], class_seq: seq,
      }, false)
      appStore.notifyDataChanged()
    },
    async queue() {
      const { db, scope } = appStore.getState()
      return { pending: await listOperations(db, scope), attention: await listNeedsAttention(db, scope) }
    },
    async rejectUndo(operation, receipt) {
      const { db, scope } = appStore.getState()
      await saveNeedsAttention(db, scope, { ...operation, ...scope }, { code: receipt.code, receipt })
      appStore.notifyDataChanged()
    },
    async lock({ notify = true } = {}) {
      const { db, scope } = appStore.getState()
      await runStorageTransaction(db, ['localLogin', 'classState'], 'readwrite', tx =>
        saveClassStateInTransaction(tx, scope, { notCreated: true }))
      if (notify) appStore.notifyDataChanged()
    },
    showDay,
    avatarButton(card, correctionSample) {
      const button = document.createElement('button')
      button.textContent = card.title
      button.setAttribute('aria-label', '點收頭像 ' + card.title)
      const supplement = correctionSample?.length ? createElement('section', { className: 'ppt-passport-card' },
        createElement('h3', null, '訂正清單 ', createElement('small', null, correctionSample.length + ' 項')),
        createElement('ul', null, correctionSample.map(({ title, round, status }) =>
          createElement('li', { key: title }, title + ' 第 ' + round + ' 輪 · ' + status)))) : null
      button.addEventListener('click', () => openVillagerPassport(card, button, { supplement }))
      document.querySelector('[data-page="work"]').prepend(button)
    },
    cancel(op_id) {
      return requestCancellation(getSyncRuntime().getCancellationContext(), appStore.getState().scope, op_id)
    },
  }
}
