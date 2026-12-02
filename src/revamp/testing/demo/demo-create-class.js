import { appStore } from '../../app/app-store.js'
import {
  applyReceiptInTransaction, listConfirmedRowsByEntity, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES,
} from '../../data/confirmed-data.js'
import { CLASS_STATUS_OPERATION } from '../../data/class-write-policy.js'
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

function fakeReceipt(operation, state, row) {
  const switching = operation.type === CLASS_STATUS_OPERATION
  const rev = switching ? row.rev + 1 : 1
  const changes = switching ? [{ entity: 'class', key: row.key, value: { status: operation.payload.status } }]
    : projectors['class.create'](operation, () => null)
  return {
    op_id: operation.op_id, status: 'committed', code: 'OK', replayed: false,
    class_seq: switching ? Math.max(state.appliedSeq, state.seenSeq) + 1 : 1, committed_at: new Date().toISOString(),
    changes: changes.map(row => ({
      ...row, prev_rev: rev - 1, rev, prev_basis_rev: rev - 1, basis_rev: rev, last_op_id: operation.op_id,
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
      const scope = withScopeLogin({ accountId: login.accountId, classId: state.classId,
        clearGeneration: state.clearGeneration }, login)
      const operations = await listOperations(db, scope)
      const toggle = operations.find(op => op.type === CLASS_STATUS_OPERATION && op.status === 'queued')
      if (toggle) {
        const [row] = await listConfirmedRowsByEntity(db, scope, 'class')
        if (row?.rev === toggle.expect?.rev) {
          const receipt = fakeReceipt(toggle, state, row)
          await writeReceipts(db, scope, { actions: [{ op_id: toggle.op_id, type: 'remove', receipt }] }, applier, Date.now)
          appStore.notifyDataChanged()
        }
      }
      if (!state.classCreation || state.classCreation.listed) continue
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
          const eligible = rows.filter(row => row.classId === originalClassId || row.classCreation?.outcome === 'committed')
          const classes = (await Promise.all(eligible.map(async state => {
            const [row] = await listConfirmedRowsByEntity(db, state, 'class')
            return row && { class_id: state.classId, class_seq: state.appliedSeq, rev: row.rev,
              last_export_at: state.last_export_at ?? null, value: row.value }
          }))).filter(Boolean)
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
