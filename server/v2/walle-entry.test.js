import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { expect, onTestFinished, test, vi } from 'vitest'
import { buildConfiguredV2App, registerV2Shutdown } from './configured-app.js'
import { fakeWalle, isAlive } from './test-support/walle-process.js'

test('正式入口收到系統停止訊號時關閉 Fastify 並等待假程序', async () => {
  const fake = await fakeWalle({ hold: true })
  const pool = new EventEmitter()
  const client = new EventEmitter()
  client.release = vi.fn()
  client.query = vi.fn()
    .mockResolvedValueOnce({ rows: [{ class_id: 'synthetic-class', student_id: 'synthetic-student', semester: '115-1' }] })
    .mockResolvedValueOnce({ rows: [{
      observation: '合成觀察', roster: [{ student_id: 'synthetic-student', seat_number: 1, name: '測試學生' }],
      locked_comment: false, locked_motto: false,
    }] })
  pool.connect = vi.fn(async () => client)
  const app = buildConfiguredV2App({ pool }, fake.env)
  const cleanup = vi.fn(async () => {})
  app.addHook('onClose', cleanup)
  onTestFinished(async () => {
    await fake.release()
    await app.close()
  })

  const signals = new EventEmitter()
  registerV2Shutdown(app, signals)
  const entry = await readFile(new URL('index.js', import.meta.url), 'utf8')
  expect(entry).toMatch(/\bregisterV2Shutdown\(app\)/u)
  expect(signals.listenerCount('SIGTERM')).toBe(1)
  expect(signals.listenerCount('SIGINT')).toBe(1)
  app.commentGeneration.trigger({ class_id: 'synthetic-class', request_op_id: 'synthetic-operation' })
  const { pid } = await fake.started()
  await Promise.all([signals.listeners('SIGTERM')[0](), signals.listeners('SIGINT')[0]()])
  await fake.expectTerminated()
  expect(isAlive(pid)).toBe(false)
  expect(signals.eventNames()).toEqual([])
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(client.query).toHaveBeenCalledTimes(2)
})
