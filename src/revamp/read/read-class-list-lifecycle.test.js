import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReadSync } from './read-sync.js'
import { listLocalClasses } from './read-queries.js'
import { classes, connection, deferred, login, now, scope, testDatabase } from './read-fixtures.test-helper.js'
import { saveLocalLogin } from '../storage/queue-storage.js'

let db
beforeEach(async () => { db = await testDatabase() })
afterEach(() => db.close())

it.each(['換會話', '離開列表'])('%s後晚到的班級清單不寫入快取', async how => {
  const reply = deferred()
  const transport = connection(reply.promise)
  const read = createReadSync({ db, transport, now })
  const controller = new AbortController()
  const pending = read.readClasses(scope.accountId, { signal: controller.signal })
  await vi.waitFor(() => expect(transport.send).toHaveBeenCalledOnce())
  if (how === '換會話') await saveLocalLogin(db, { ...login, token: '測試新權杖' })
  else controller.abort()
  reply.resolve(classes)
  expect(await pending).toEqual({ kind: how === '換會話' ? 'account_changed' : 'stopped' })
  expect(await listLocalClasses(db, scope.accountId)).toEqual([])
})
