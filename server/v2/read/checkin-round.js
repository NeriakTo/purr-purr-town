import { readClassSnapshot } from '../db.js'
import { RequestError } from '../errors.js'

export async function loadCheckinRound(pool, config, { classId, taskId, roundId, includeUndoEligibility }, actor) {
  const result = await readClassSnapshot(pool, config, async client => {
    const { rows: [{ result }] } = await client.query(
      'SELECT ppt.read_checkin_round($1, $2, $3, $4::jsonb) AS result', [classId, taskId, roundId, actor],
    )
    return result
  })
  if (result.error) throw new RequestError(result.error)
  if (includeUndoEligibility) return result
  const { undo_eligibility: _eligibility, ...original } = result
  return original
}
