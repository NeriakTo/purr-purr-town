import { afterEach, expect, test, vi } from 'vitest'
import { createCommentReadCadence } from './comment-read-cadence.js'

afterEach(() => vi.useRealTimers())

test.each([[false, 5000], [true, 30000]])('配置 GAS：%s，間隔 %d 毫秒且不堆讀', (gas, delay) => {
  vi.useFakeTimers()
  let status = { status: 'reading', pending: true }
  let visible = true
  const request = vi.fn()
  const cadence = createCommentReadCadence({ gas, request, getState: () => status, isVisible: () => visible })
  const scope = { accountId: '測試帳號', classId: '測試班' }
  const stop = cadence.start(scope)
  vi.advanceTimersByTime(delay)
  expect(request).not.toHaveBeenCalled()
  status = { status: 'idle', pending: false }
  vi.advanceTimersByTime(delay - 1)
  expect(request).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(request.mock.calls).toEqual([[scope]])
  stop()
  const stopAgain = cadence.start(scope)
  visible = false
  vi.advanceTimersByTime(delay * 2)
  expect(request).toHaveBeenCalledTimes(1)
  visible = true
  vi.advanceTimersByTime(delay)
  expect(request).toHaveBeenCalledTimes(2)
  stopAgain()
  vi.advanceTimersByTime(delay * 2)
  expect(request).toHaveBeenCalledTimes(2)
})
