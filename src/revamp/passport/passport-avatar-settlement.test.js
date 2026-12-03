import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { listConfirmedRows } from '../data/confirmed-data.js'
import { deferred } from '../read/read-fixtures.test-helper.js'
import { lookupOperations } from '../sender/lookup.js'
import { committedReceiptEvent } from '../sender/request-effects.js'
import { fixture, http, now, scope } from '../sender/settlement-fixtures.test-helper.js'
import { withScopeLogin } from '../session/login-identity.js'
import { createOperations, getLocalLogin, listNeedsAttention, listOperations, saveClassState } from '../storage/queue-storage.js'

const avatar = { type: 'student.update_profile', payload: { student_id: 'test-student', avatar: 'v2:fox' }, expect: { rev: 1 } }
const lookupResponse = (op, committed) => ({
  op_id: op.op_id, op_type: op.type, replayed: false, warnings: [],
  status: committed ? 'committed' : 'rejected', code: committed ? 'OK' : 'STALE_STATE',
  class_seq: committed ? 1 : null, committed_at: committed ? new Date(now).toISOString() : null,
  changes: [], result: { noop: true, transactions: [], effects_added: [], effects_reversed: [] },
})

test('頭像收據的成立通知與拒收後補讀沿原工作階段', async () => {
  const f = await fixture()
  try {
    const login = await getLocalLogin(f.db)
    const active = withScopeLogin({ ...scope, clearGeneration: 1 }, login)
    await saveClassState(f.db, scope, { clearGeneration: 1 })
    const [applied, stale] = await createOperations(f.db, active, [avatar, avatar])
    const accepted = lookupResponse(applied, true)
    expect(committedReceiptEvent(active, applied, accepted).login).toEqual(active.login)
    f.context.transport.send.mockResolvedValue(http({
      server_time: new Date(now).toISOString(), results: [accepted, lookupResponse(stale, false)],
    }))
    const result = await lookupOperations(f.context, active, [applied.op_id, stale.op_id])
    expect(result.results).toMatchObject([{ kind: 'settled' }, { kind: 'settled', outcome: 'rejected' }])
    const [read] = f.context.onReadNeeded.mock.lastCall
    expect(read.clearGeneration).toBe(1)
    expect(read.login).toEqual(active.login)
    expect(f.context.onSettled.mock.calls.map(([event]) => event.login)).toEqual([active.login, active.login])
    expect((await listNeedsAttention(f.db, active)).map(row => row.op_id)).toEqual([stale.op_id])
  } finally {
    await f.close()
  }
})

for (const committed of [true, false]) {
  test('頭像查詢' + (committed ? '成立' : '拒收') + '晚到，舊代次不能寫收據或觸發補讀', async () => {
    const f = await fixture()
    const sent = deferred()
    const receive = deferred()
    try {
      const login = await getLocalLogin(f.db)
      const active = withScopeLogin({ ...scope }, login)
      const [op] = await createOperations(f.db, active, [avatar])
      f.context.transport.send.mockImplementation(call => { sent.resolve(call); return receive.promise })
      const pending = lookupOperations(f.context, active, [op.op_id])
      expect(await sent.promise).toMatchObject({ path: '/api/v2/ops/lookup' })
      await saveClassState(f.peer, scope, { clearGeneration: 1, clearedLocally: true })
      receive.resolve(http({ server_time: new Date(now).toISOString(), results: [lookupResponse(op, committed)] }))
      expect(await pending).toEqual({ kind: 'complete', results: [{ kind: 'not_found', op_id: op.op_id }] })
      expect(await listOperations(f.db, active)).toMatchObject([op])
      expect(await listConfirmedRows(f.db, active)).toEqual([])
      expect(await listNeedsAttention(f.db, active)).toEqual([])
      expect(f.context.onReadNeeded).not.toHaveBeenCalled()
      expect(f.context.onSettled).not.toHaveBeenCalled()
    } finally {
      receive.resolve(http({ results: [] }))
      await f.close()
    }
  })
}
