import { appStore } from '../../app/app-store.js'
import {
  applyReceiptInTransaction, listConfirmedRowsByEntity, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES,
} from '../../data/confirmed-data.js'
import { projectors } from '../../ops/index.js'
import { listLocalClasses } from '../../read/read-queries.js'
import { createReadSync } from '../../read/read-sync.js'
import { writeReceipts } from '../../sender/sender-storage.js'
import { sameWorkspace, withScopeLogin } from '../../session/login-identity.js'
import { getLocalLogin, listOperations } from '../../storage/queue-storage.js'
import { demoClassId } from './demo-class.js'
import { demoServerTime } from './demo-backup.js'

const applier = {
  stores: RECEIPT_APPLY_STORES,
  applyReceipt: applyReceiptInTransaction,
  observeSubmitSequence: observeSubmitSequenceInTransaction,
}

function fakeReceipt(operation) {
  return {
    op_id: operation.op_id, status: 'committed', code: 'OK', replayed: false,
    class_seq: 1, committed_at: new Date().toISOString(),
    changes: projectors['class.create'](operation, () => null).map(row => ({
      ...row, prev_rev: 0, rev: 1, prev_basis_rev: 0, basis_rev: 1, last_op_id: operation.op_id,
    })),
    warnings: [], result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
  }
}

export function observeDemoClassCreation(db, login) {
  const originalClassId = demoClassId(login)
  if (!db || !originalClassId) return undefined
  let active = true
  let busy = false
  let again = false

  async function settle() {
    const states = await listLocalClasses(db, login.accountId)
    for (const state of states) {
      if (!active || !sameWorkspace(login, await getLocalLogin(db))) return
      if (!state.classCreation || state.classCreation.listed) continue
      const scope = withScopeLogin({ accountId: login.accountId, classId: state.classId,
        clearGeneration: state.clearGeneration }, login)
      const operations = await listOperations(db, scope)
      const operation = operations.find(op => op.op_id === state.createOpId && op.status === 'queued')
      if (operation) {
        const receipt = fakeReceipt(operation)
        await writeReceipts(db, scope, { actions: [{ op_id: operation.op_id, type: 'remove', receipt }] },
          applier, Date.now)
      } else if (state.classCreation.outcome !== 'committed') continue
      const sync = createReadSync({
        db, now: Date.now,
        transport: { async send() {
          const rows = await listLocalClasses(db, login.accountId)
          const classes = rows.filter(row => row.classCreation?.outcome === 'committed').map(row => ({
            class_id: row.classId, class_seq: row.appliedSeq, rev: 1, last_export_at: null,
            value: projectors['class.create'](row.classCreation, () => null)[0].value,
          }))
          const originalScope = { accountId: login.accountId, classId: originalClassId }
          const [original] = await listConfirmedRowsByEntity(db, originalScope, 'class')
          if (original) classes.push({ class_id: originalClassId, class_seq: 1, rev: original.rev,
            last_export_at: null, value: original.value })
          return { kind: 'http', status: 200, via: 'direct', bodyText: JSON.stringify({ classes, server_time: demoServerTime() }) }
        } },
      })
      if ((await sync.readClasses(login.accountId, { scope })).kind === 'success') appStore.notifyDataChanged()
    }
  }

  async function refresh() {
    if (!active || busy) {
      again = active
      return
    }
    busy = true
    try {
      do {
        again = false
        await settle()
      } while (active && again)
    } catch (error) {
      console.error('示範建班結算失敗', error)
    } finally {
      busy = false
    }
  }

  const unsubscribe = appStore.subscribeDataChanged(refresh)
  void refresh()
  return () => {
    active = false
    unsubscribe()
  }
}
