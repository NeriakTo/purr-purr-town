import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import submit from '../../../docs/revamp/frontend-queue/samples/submit-committed.json'
import {
  applyReceiptInTransaction, observeSubmitSequenceInTransaction, RECEIPT_APPLY_STORES,
} from '../data/confirmed-data.js'
import { createClass } from '../ops/index.js'
import { createSender } from '../sender/sender.js'
import { createIndexedDbRelayPassStore } from '../session/session.js'
import { createOperations, getClassState, saveClassState } from '../storage/queue-storage.js'
import { createReadCoordinator } from './read-coordinator.js'
import { classes, deferred, http, incremental, now, scope, singlePage, testDatabase } from './read-fixtures.test-helper.js'
import { createReadSync } from './read-sync.js'

let db
let sender
let coordinator

beforeEach(async () => { db = await testDatabase() })
afterEach(async () => {
  await sender?.stop()
  await coordinator?.stop()
  sender = undefined
  coordinator = undefined
  db.close()
})

function wire({ firstSubmitSeq, readBody }) {
  let idle = deferred()
  const readComplete = deferred()
  const clock = { now, setTimeout: () => idle.resolve(), clearTimeout() {} }
  const readRequest = vi.fn()
  let nextSubmitSeq = firstSubmitSeq
  const transport = {
    send: vi.fn(async ({ path, bodyText }) => {
      const body = JSON.parse(bodyText)
      if (path === '/api/v2/ops') {
        const class_seq = nextSubmitSeq++
        const receipts = body.ops.map(({ op_id }) => ({ ...submit.receipts[0], op_id, class_seq }))
        return http({ ...submit, class_seq, receipts })
      }
      readRequest(path, body)
      if (path === '/api/v2/read/state' || path === '/api/v2/read/changes') return http(readBody)
    }),
  }
  coordinator = createReadCoordinator({
    db, transport, now, setTimeout: vi.fn(), clearTimeout: vi.fn(),
    onStateChange: state => {
      if (state.result) readComplete.resolve(state.result)
    },
  })
  coordinator.start()
  const onReadNeeded = vi.fn(coordinator.onReadNeeded)
  sender = createSender({
    db, transport, clock, onReadNeeded,
    receiptApplier: {
      stores: RECEIPT_APPLY_STORES,
      applyReceipt: applyReceiptInTransaction,
      observeSubmitSequence: observeSubmitSequenceInTransaction,
    },
    relayPassStore: createIndexedDbRelayPassStore({ db }),
    locks: { request: async (name, _options, callback) => callback({ name }) },
  })

  return {
    onReadNeeded, readRequest, readComplete: readComplete.promise,
    async send(trigger) {
      await createOperations(db, scope, [{ type: '測試操作', payload: {} }])
      idle = deferred()
      trigger()
      await idle.promise
    },
  }
}

it('收據跳號時未整班讀過的班級先走整班讀取', async () => {
  expect((await getClassState(db, scope)).readSyncedSeq ?? 0).toBe(0)
  const integration = wire({ firstSubmitSeq: 5, readBody: { ...singlePage, class_seq: 5 } })
  await integration.send(sender.start)
  expect(await integration.readComplete).toEqual({ kind: 'success', mode: 'full', classSeq: 5 })
  expect(integration.readRequest.mock.calls).toEqual([['/api/v2/read/state', { class_id: scope.classId }]])
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 5, readSyncedSeq: 5 })
})

it('收據跳號時從讀取同步序號補齊，後續連號收據不用再讀', async () => {
  await saveClassState(db, scope, { readSyncedSeq: 3, appliedSeq: 4, seenSeq: 4 })
  const integration = wire({ firstSubmitSeq: 6, readBody: { ...incremental, class_seq: 6 } })
  await integration.send(sender.start)
  expect(await integration.readComplete).toEqual({ kind: 'success', mode: 'incremental', classSeq: 6 })
  expect(integration.onReadNeeded.mock.calls).toEqual([[{ ...scope, readSinceSeq: 4 }]])
  expect(integration.readRequest.mock.calls).toEqual([['/api/v2/read/changes', { class_id: scope.classId, since_seq: 3 }]])
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 6, readSyncedSeq: 6 })

  await integration.send(sender.wake)
  expect(integration.onReadNeeded).toHaveBeenCalledTimes(1)
  expect(integration.readRequest).toHaveBeenCalledTimes(1)
  expect(await getClassState(db, scope)).toMatchObject({ appliedSeq: 7, readSyncedSeq: 6 })
})

it('班級清單列入或略過新班時都保留同列的建班編號', async () => {
  let next = 0
  const { kind, classId, operation } = await createClass(db, { accountId: scope.accountId }, {
    name: '測試新班', teacher_name: '', alias: '', school_year: '115', student_count: 0,
  }, {
    now, randomUUID: () => '00000000-0000-4000-8000-' + String(++next).padStart(12, '0'),
  })
  expect(kind).toBe('created')
  const newScope = { accountId: scope.accountId, classId }
  const createOpId = operation.op_id
  expect(await getClassState(db, newScope)).toMatchObject({ createOpId })

  const item = { ...classes.classes[0], class_id: classId, class_seq: 1 }
  const transport = { send: vi.fn()
    .mockResolvedValueOnce(http({ ...classes, classes: [] }))
    .mockResolvedValueOnce(http({ ...classes, classes: [item] })) }
  const sync = createReadSync({ db, transport, now })
  expect(await sync.readClasses(scope.accountId)).toMatchObject({ kind: 'success' })
  expect(await getClassState(db, newScope)).toMatchObject({ createOpId, listedOnServer: false })
  expect(await sync.readClasses(scope.accountId)).toMatchObject({ kind: 'success' })
  expect(await getClassState(db, newScope)).toMatchObject({
    createOpId, classSummary: item.value, classSummaryRev: item.rev, listedOnServer: true, notCreated: false,
  })
})
