import { createHash } from 'node:crypto'
import { readQuery, writeTransaction } from '../db.js'

const activeToken = 'token_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > clock_timestamp())'
const needsTouch = "(last_used_at IS NULL OR last_used_at < clock_timestamp() - interval '60 seconds')"
const selectToken = `
  SELECT token_id, class_ids, ${needsTouch} AS needs_touch
  FROM ppt_web_state.mcp_tokens
  WHERE ${activeToken}
`

export function hashMcpToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

export async function authenticateToken(pool, authorization) {
  const token = typeof authorization === 'string' && /^Bearer ([0-9a-f]{64})$/i.exec(authorization)?.[1]
  if (!token) return undefined
  const hash = hashMcpToken(token)
  const { rows: [active] } = await readQuery(pool, selectToken, [hash])
  if (!active?.needs_touch) return active && { ...active, hash }

  const touched = await writeTransaction(pool, { lockTimeoutMs: 1000, statementTimeoutMs: 3000 }, async client => {
    const { rows: [updated] } = await client.query(`
      UPDATE ppt_web_state.mcp_tokens SET last_used_at = clock_timestamp()
      WHERE ${activeToken} AND ${needsTouch}
      RETURNING token_id, class_ids
    `, [hash])
    return updated
  })
  if (touched) return { ...touched, hash }

  // A concurrent touch, revocation or expiry can prevent the update. Recheck authorization.
  const { rows: [current] } = await readQuery(pool, selectToken, [hash])
  return current && { ...current, hash }
}
