import { appStore } from './app-store.js'
import { createSyncRuntime } from './sync-runtime.js'

let runtime

export function getSyncRuntime() {
  return runtime ?? null
}

export function startSyncRuntime({ backendOrigin, gasUrl }) {
  runtime ??= createSyncRuntime({
    store: appStore, backendOrigin, gasUrl,
    fetch: (...args) => globalThis.fetch(...args),
    locks: globalThis.navigator?.locks,
    openChannel: typeof globalThis.BroadcastChannel === 'function'
      ? name => new globalThis.BroadcastChannel(name) : undefined,
    onlineEvents: globalThis.window,
    visibility: globalThis.document,
    clock: {
      now: Date.now,
      setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
      clearTimeout: timer => globalThis.clearTimeout(timer),
    },
    randomUUID: () => globalThis.crypto.randomUUID(),
  })
  runtime.start()
  return runtime
}
