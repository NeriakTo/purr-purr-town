import { expect, it, vi } from 'vitest'
import { createWaveMeter } from './island-wave-meter.js'

function setup() {
  vi.useFakeTimers()
  let now = 0
  const pending = []
  const decision = vi.fn()
  const meter = createWaveMeter({
    performance: { now: () => now },
    setTimeout,
    clearTimeout,
  }, decision)

  function submit(at) {
    now = at
    const render = vi.fn()
    const cancel = vi.fn()
    meter.measure(render, done => {
      pending.push({ at, done, cancel })
      return cancel
    })
    expect(render).toHaveBeenCalledOnce()
  }

  function complete(index, elapsed) {
    const sample = pending[index]
    now = sample.at + elapsed
    sample.done(true)
  }

  return { meter, decision, pending, submit, complete }
}

it.each([
  [[20, 40, 80], false],
  [[30, 45, 90], false],
  [[30, 46, 80], true],
  [[46, 44, 45], false],
  [[80, 20, 40], false],
])('以提交順序記錄結果，依中位數判定 %j', (times, slow) => {
  const h = setup()
  try {
    h.submit(0)
    h.submit(35)
    expect(h.decision).not.toHaveBeenCalled()
    expect(h.meter.canSample()).toBe(true)
    h.submit(70)
    expect(h.meter.canSample()).toBe(false)
    const order = [0, 1, 2].sort((a, b) => a * 35 + times[a] - (b * 35 + times[b]))
    for (const index of order) h.complete(index, times[index])
    expect(h.decision.mock.calls).toEqual([[{ slow, reason: 'median', samples: times }]])
  } finally {
    vi.useRealTimers()
  }
})

it('第三張後一秒才判逾時，取消所有未決訊號，忽略晚回', () => {
  const h = setup()
  try {
    h.submit(0)
    vi.advanceTimersByTime(120)
    h.submit(120)
    vi.advanceTimersByTime(120)
    h.submit(240)
    vi.advanceTimersByTime(999)
    expect(h.decision).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(h.decision.mock.calls).toEqual([[{ slow: true, reason: 'timeout', samples: [null, null, null] }]])
    for (const sample of h.pending) expect(sample.cancel).toHaveBeenCalledOnce()
    h.complete(0, 1300)
    expect(h.decision).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it('清除後接受新取樣，忽略舊回呼，量測失敗立即判慢', () => {
  const h = setup()
  try {
    h.submit(0)
    h.meter.reset()
    h.complete(0, 12)
    expect(h.decision).not.toHaveBeenCalled()
    expect(h.pending[0].cancel).toHaveBeenCalledOnce()
    h.submit(35)
    h.pending[1].done(false)
    expect(h.decision.mock.calls).toEqual([[{ slow: true, reason: 'gpu', samples: [null] }]])
  } finally {
    vi.useRealTimers()
  }
})
