import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'
import { createOperation, projectors } from './index.js'
import { newSettingKeys } from './settings.definitions.js'
import { openQueueDatabase, saveLocalLogin } from '../storage/queue-storage.js'

const scope = { accountId: '測試帳號', classId: '測試班' }

async function select(value, verify) {
  const db = await openQueueDatabase({ factory: new IDBFactory() })
  const payload = { key: 'dutyJobId', value }
  try {
    await saveLocalLogin(db, { accountId: scope.accountId })
    const result = await createOperation(db, scope, 'setting.set', payload, { randomUUID, now: Date.now })
    verify(result, payload)
  } finally {
    db.close()
  }
}

test.each(['合成職務編號', null])('接受值日職務設定 %j 並預估設定列', value => select(value, (result, payload) => {
  expect(result.kind).toBe('created')
  expect(result.operation.payload).toEqual(payload)
  expect(result.operation.expect).toEqual({ rev: 0 })
  expect(projectors['setting.set'](result.operation)).toEqual([{ entity: 'setting', key: { key: payload.key }, value: { value } }])
  expect(newSettingKeys).not.toContain(payload.key)
}))

test.each(['', 3, {}])('拒絕無效值日職務值 %j', value => select(value, result => {
  expect(result.kind).toBe('invalid_input')
  expect(result.field).toBe('value')
}))
