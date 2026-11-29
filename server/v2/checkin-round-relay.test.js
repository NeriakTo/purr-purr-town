import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'

test('GAS 允許老師使用點收輪次讀取路由，保留上游狀態與內容', async () => {
  const source = await readFile(new URL('../../gas/relay-v2/Code.gs', import.meta.url), 'utf8')
  const backend = 'https://example.invalid'
  const fetch = vi.fn(() => ({ getResponseCode: () => 200, getContentText: () => '{"round":null}' }))
  const context = {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({ PPT_RELAY_BACKEND_URL: backend, PPT_V2_RELAY_KEY: '測試轉送' })[key],
    }) },
    UrlFetchApp: { fetch },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: output => ({ setMimeType: () => output }) },
  }
  runInNewContext(source, context)
  const path = '/api/v2/read/checkin-round'
  const token = 'a'.repeat(64)
  const bodyText = '{"class_id":"測試班級1","task_id":"測試作業1"}'
  const result = context.doPost({ postData: { contents: JSON.stringify({ v: 1, path, token, body_text: bodyText }) } })
  expect(JSON.parse(result)).toEqual({ v: 1, via: 'gas', http_status: 200, body_text: '{"round":null}' })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith(backend + path, expect.objectContaining({
    method: 'post', payload: bodyText, headers: { Authorization: 'Bearer ' + token, 'x-ppt-relay-key': '測試轉送' },
  }))
})
