import { expect, test, vi } from 'vitest'
import { createMemoryRelayPassStore, createTransport } from '../net/transport.js'
import { decodeCheckinRound, fetchCheckinRound } from './checkin-round.js'

const selection = { taskId: '測試作業1' }
const http = (status, body) => ({ kind: 'http', status, bodyText: JSON.stringify(body) })

test.each([
  [{ kind: 'gas_error', code: 'ROUTE_NOT_ALLOWED' }, 'route_unavailable'],
  [http(404, { statusCode: 404, error: 'Not Found' }), 'route_unavailable'],
  [http(404, { error: { code: 'NOT_FOUND' } }), 'task_not_found'],
  [http(401, { error: { code: 'AUTH_EXPIRED' } }), 'login_required'],
  [{ kind: 'gas_error', code: 'RELAY_FORBIDDEN' }, 'relay_pass_required'],
  [{ kind: 'lost', reason: 'headers_timeout' }, 'timeout'],
  [http(200, { round: null }), 'invalid_response'],
  [http(500, { error: { code: 'INTERNAL_ERROR' } }), 'server_error'],
])('區分讀取回覆 %j 為 %s', (response, kind) => {
  expect(decodeCheckinRound(response, selection).kind).toBe(kind)
})

test('固定 ID 與作業不合的快照無法當原輪顯示', () => {
  const round = {
    v: 1, round_id: '測試原筆1', batch_id: null, task_id: selection.taskId, title: '測試作業1', view_date: '2026-11-22',
    registered_seq: 1, registered_at: '2026-11-22T07:15:00.000Z', device_created_at: '2026-11-22T07:00:00.000Z',
    created_by: '測試帳號1',
    originals: [{ op_id: '測試原筆1', student_id: '測試01', mark: 'on_time', automatic: true, name: '測試01',
      seat: 1, before: 'pending', estimated_deduction: 0 }],
    skipped: [],
  }
  const response = http(200, { v: 1, class_seq: 0, server_time: round.registered_at, round, receipts: [] })
  expect(decodeCheckinRound(response, { ...selection, roundId: round.round_id }).kind).toBe('round')
  expect(decodeCheckinRound(response, { ...selection, roundId: '測試原筆2' }).kind).toBe('invalid_response')
  expect(decodeCheckinRound(response, { taskId: '測試作業2' }).kind).toBe('invalid_response')
})

test('新版查詢可用既有轉送信封，舊轉送白名單另行分流', async () => {
  const direct = 'http://127.0.0.1:4400'
  const relay = 'http://127.0.0.1:4410'
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error('測試直連失敗'))
    .mockImplementationOnce(async (url, options) => {
      expect(url).toBe(relay + '/')
      const { path, body_text, relay_pass } = JSON.parse(options.body)
      expect(path).toBe('/api/v2/read/checkin-round')
      expect(JSON.parse(body_text)).toEqual({ class_id: '測試班1', task_id: selection.taskId, round_id: '測試原輪1' })
      expect(relay_pass).toBe('測試通行碼')
      return new Response(JSON.stringify({ v: 1, http_status: 0, gas_error: 'ROUTE_NOT_ALLOWED' }))
    })
  const transport = createTransport({ fetch, backendOrigin: direct, gasUrl: relay,
    relayPassStore: createMemoryRelayPassStore('測試通行碼'), clock: { now: Date.now, setTimeout, clearTimeout } })
  const response = await fetchCheckinRound(transport, { ...selection, classId: '測試班1', roundId: '測試原輪1' })
  expect(response).toEqual({ kind: 'route_unavailable' })
  expect(fetch).toHaveBeenCalledTimes(2)
})
