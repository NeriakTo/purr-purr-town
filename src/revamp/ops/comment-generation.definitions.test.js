import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { listOperations, openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'
import { createOperation, describeTargets, projectors } from './index.js'

const scope = { accountId: '測試帳號', classId: '測試班' }
const key = { student_id: '測試01', semester: '114-1' }
const input = { ...key, expect: { rev: 3 } }
const options = { now: Date.now, randomUUID, isConnectionReady: () => true }

test('生成只接受同列鍵及版本，斷線不入列，預估只標生成中', async () => {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    const create = (fields, settings = options) => createOperation(db, scope, 'comment.request_generation', fields, settings)
    expect(await create({ ...input, observation: '測試不應送出' })).toMatchObject({ kind: 'invalid_input', field: 'payload' })
    expect(await create(input, { ...options, isConnectionReady: () => false })).toEqual({ kind: 'connection_required' })
    expect(await listOperations(db, scope)).toEqual([])
    const result = await create(input)
    expect(result).toMatchObject({ kind: 'created', operation: { payload: key, expect: { rev: 3 } } })
    expect(describeTargets(result.operation)).toMatchObject({ targets: [{ entity: 'comment', key }] })
    expect(projectors['comment.request_generation'](result.operation)).toEqual([
      { entity: 'comment', key, value: { generation_status: 'generating' } },
    ])
  } finally {
    db.close()
  }
})
