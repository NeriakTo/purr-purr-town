import { describeTargets } from '../ops/index.js'
import { readSyncSummary } from '../status/sync-summary.js'
import { getSyncRuntime } from './sync-runtime-browser.js'

export function readCurrentSyncSummary(db, scope, options) {
  const runtime = options?.includeConnection ? getSyncRuntime() : null
  const transportRoute = runtime?.getTransport()?.getRememberedRoute()?.via
  return readSyncSummary(db, scope, {
    ...options, describeTargets, transportRoute, senderState: runtime?.getState().sender,
  })
}
