import { randomBytes, randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import pg from 'pg'
import { readQuery } from '../db.js'
import { hashMcpToken } from './tokens.js'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const usage = '用法：issue --label <文字> --class <班級編號>… [--expires-days N] | revoke <token_id> | list'

function invalidCommand() {
  return new TypeError(usage)
}

function issueOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      label: { type: 'string' },
      class: { type: 'string', multiple: true },
      'expires-days': { type: 'string' },
    },
  })
  const label = values.label?.trim()
  const classes = [...new Set(values.class)]
  if (!label || !classes.length || classes.some(classId => !classId.trim())) throw invalidCommand()
  const days = values['expires-days']
  // Keep the expiry within the date range that Node and PostgreSQL can both read back.
  if (days !== undefined && (!/^[1-9]\d*$/.test(days) || Number(days) > 99000000)) throw invalidCommand()
  return { label, classes, expiresDays: days ?? null }
}

export async function runTokenCommand(pool, [command, ...args], print = console.log) {
  if (command === 'issue') {
    const { label, classes, expiresDays } = issueOptions(args)
    const token = randomBytes(32).toString('hex')
    await readQuery(pool, `
      INSERT INTO ppt_web_state.mcp_tokens (token_id, token_hash, label, class_ids, expires_at)
      VALUES ($1, $2, $3, $4, statement_timestamp() + $5::integer * interval '24 hours')
    `, [randomUUID(), hashMcpToken(token), label, classes, expiresDays])
    print(token)
    return
  }
  if (command === 'revoke' && args.length === 1 && uuid.test(args[0])) {
    const result = await readQuery(pool, `
      UPDATE ppt_web_state.mcp_tokens SET revoked_at = coalesce(revoked_at, statement_timestamp())
      WHERE token_id = $1
    `, args)
    if (!result.rowCount) throw new TypeError('找不到權杖編號')
    return
  }
  if (command === 'list' && args.length === 0) {
    const { rows } = await readQuery(pool, `
      SELECT token_id, label, class_ids, created_at, expires_at, revoked_at, last_used_at
      FROM ppt_web_state.mcp_tokens ORDER BY created_at, token_id
    `, [])
    print(JSON.stringify(rows))
    return
  }
  throw invalidCommand()
}

async function main() {
  const connectionString = process.env.PPT_V2_DATABASE_URL
  if (!connectionString) {
    console.error('請設定 PPT_V2_DATABASE_URL')
    process.exitCode = 1
    return
  }
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000, max: 1 })
  try {
    await runTokenCommand(pool, process.argv.slice(2))
  } catch (error) {
    const message = error instanceof TypeError && error.message === '找不到權杖編號'
      ? error.message : error.code === 'SERVER_BUSY' || error.code === 'INTERNAL_ERROR' ? '權杖資料庫操作失敗' : usage
    console.error(message)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
