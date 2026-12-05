import { createHash } from 'node:crypto'
import { writeTransaction } from '../db.js'

export function hashMcpToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

export async function authenticateToken(pool, authorization) {
  const token = typeof authorization === 'string' && /^Bearer ([0-9a-f]{64})$/i.exec(authorization)?.[1]
  if (!token) return undefined
  return writeTransaction(pool, { lockTimeoutMs: 1000, statementTimeoutMs: 3000 }, async client => {
    const { rows: [active] } = await client.query(`
      UPDATE ppt_web_state.mcp_tokens SET last_used_at = clock_timestamp()
      WHERE token_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > clock_timestamp())
      RETURNING token_id, class_ids
    `, [hashMcpToken(token)])
    return active
  })
}
