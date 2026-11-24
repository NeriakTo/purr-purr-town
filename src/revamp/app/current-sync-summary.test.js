import { expect, it } from 'vitest'
import { saveNeedsAttention } from '../storage/queue-storage.js'
import { fixture, scope } from './sync-runtime.test-helper.js'
import { readCurrentSyncSummary } from './current-sync-summary.js'

it('兩筆同一位學生與作業的連續拒絕合併成一則', async () => {
  const f = await fixture()
  try {
    await f.signIn()
    const first = await f.enqueue()
    const second = await f.enqueue('late')
    expect(second.expect).toEqual({ after_op: first.op_id })
    for (const operation of [first, second]) {
      await saveNeedsAttention(f.db, scope, operation, { reason: 'STALE_STATE' })
    }
    expect(await readCurrentSyncSummary(f.db, scope, { now: f.clock.now() })).toMatchObject({ issues: 1 })
  } finally {
    await f.close()
  }
})
