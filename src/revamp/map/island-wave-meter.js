const WAVE_LIMIT_MS = 45
const SAMPLE_TIMEOUT_MS = 1000
const SAMPLE_COUNT = 3

export function createWaveMeter(browser, onDecision) {
  let samples = []
  let timeout

  function reset() {
    if (timeout !== undefined) browser.clearTimeout(timeout)
    timeout = undefined
    const stale = samples
    samples = []
    for (const sample of stale) sample.cancel?.()
  }

  function finish(reason) {
    const times = samples.map(sample => sample.elapsed)
    const slow = reason !== 'median' || [...times].sort((a, b) => a - b)[1] > WAVE_LIMIT_MS
    reset()
    onDecision({ slow, reason, samples: times })
  }

  function canSample() {
    return samples.length < SAMPLE_COUNT
  }

  function measure(render, observe) {
    const batch = samples
    const started = browser.performance.now()
    render()
    if (batch !== samples) return
    const sample = { elapsed: null, cancel: null }
    samples.push(sample)
    if (!canSample()) timeout = browser.setTimeout(() => finish('timeout'), SAMPLE_TIMEOUT_MS)

    function complete(ok) {
      if (batch !== samples || sample.elapsed !== null) return
      if (!ok) {
        finish('gpu')
        return
      }
      sample.elapsed = browser.performance.now() - started
      if (!canSample() && samples.every(item => item.elapsed !== null)) finish('median')
    }

    try {
      const cancel = observe(complete)
      if (batch === samples) sample.cancel = cancel
      else cancel?.()
    } catch {
      complete(false)
    }
  }

  return { canSample, measure, reset }
}

export function observeGpuCompletion(gl, browser, complete) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (!fence) {
    complete(false)
    return
  }

  let pending = true
  let timer
  function cancel() {
    if (!pending) return
    pending = false
    browser.clearTimeout(timer)
    gl.deleteSync(fence)
  }

  try {
    gl.flush()
    function poll() {
      let status
      try {
        status = gl.clientWaitSync(fence, 0, 0)
      } catch {
        status = gl.WAIT_FAILED
      }
      if (status === gl.TIMEOUT_EXPIRED) {
        timer = browser.setTimeout(poll, 0)
        return
      }
      cancel()
      complete(status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED)
    }
    timer = browser.setTimeout(poll, 0)
  } catch (error) {
    cancel()
    throw error
  }
  return cancel
}
