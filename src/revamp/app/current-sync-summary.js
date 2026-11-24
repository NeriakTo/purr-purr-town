import { describeTargets } from '../ops/index.js'
import { readSyncSummary } from '../status/sync-summary.js'

export function readCurrentSyncSummary(db, scope, options) {
  return readSyncSummary(db, scope, { ...options, describeTargets })
}
