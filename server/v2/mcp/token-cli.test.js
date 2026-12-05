import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openWebTestDatabase } from '../test-support/database.js'
import { runTokenCommand } from './token-cli.js'
import { authenticateToken } from './tokens.js'

it('issue 至少需要一個非空班級，錯誤參數不查資料庫', async () => {
  const pool = { connect: vi.fn() }
  const print = vi.fn()
  for (const args of [
    ['issue', '--label', '假權杖'], ['issue', '--label', '假權杖', '--class', ''],
    ['issue', '--label', '假權杖', '--class', '甲', '--expires-days', '-1'],
  ]) {
    await expect(runTokenCommand(pool, args, print)).rejects.toThrow()
  }
  expect(pool.connect).not.toHaveBeenCalled()
  expect(print).not.toHaveBeenCalled()
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('本機假權杖', () => {
  let database
  let pool

  beforeAll(async () => {
    database = await openWebTestDatabase()
    pool = database.createWebsitePool()
  }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  it('issue 只印一次原文，資料庫只留雜湊，list 只列中繼資料', async () => {
    const print = vi.fn()
    await runTokenCommand(pool, ['issue', '--label', '合成資料', '--class', '甲', '--class', '乙', '--expires-days', '2'], print)
    expect(print).toHaveBeenCalledTimes(1)
    const [[token]] = print.mock.calls
    expect(token).toMatch(/^[a-f0-9]{64}$/)
    const hash = createHash('sha256').update(token).digest('hex')
    const { rows } = await pool.query("SELECT * FROM ppt_web_state.mcp_tokens WHERE label = '合成資料'")
    expect(rows).toMatchObject([{
      token_hash: hash, class_ids: ['甲', '乙'], revoked_at: null, last_used_at: null,
    }])
    expect(JSON.stringify(rows)).not.toContain(token)
    const [{ created_at, expires_at }] = rows
    expect(expires_at - created_at).toBe(2 * 24 * 60 * 60 * 1000)
    print.mockClear()
    await runTokenCommand(pool, ['list'], print)
    expect(print).toHaveBeenCalledTimes(1)
    const [[listing]] = print.mock.calls
    expect(JSON.parse(listing)).toEqual(expect.arrayContaining([expect.objectContaining({
      label: '合成資料', token_id: rows[0].token_id, class_ids: ['甲', '乙'],
    })]))
    expect(listing).not.toContain(token)
    expect(listing).not.toContain(hash)
    expect(listing).not.toContain('token_hash')
  })

  it('查核會記錄使用時間，撤銷與到期後同一原文立即失效', async () => {
    const print = vi.fn()
    await runTokenCommand(pool, ['issue', '--label', '撤除測試', '--class', '甲'], print)
    await runTokenCommand(pool, ['issue', '--label', '到期測試', '--class', '乙'], print)
    const [[revocable], [expiring]] = print.mock.calls
    const { token_id } = await authenticateToken(pool, 'Bearer ' + revocable)
    const { rows: [used] } = await pool.query('SELECT last_used_at FROM ppt_web_state.mcp_tokens WHERE token_id = $1', [token_id])
    expect(used.last_used_at).toBeInstanceOf(Date)
    await runTokenCommand(pool, ['revoke', token_id], print)
    await runTokenCommand(pool, ['revoke', token_id], print)
    await pool.query("UPDATE ppt_web_state.mcp_tokens SET expires_at = created_at WHERE label = '到期測試'")
    for (const authorization of [undefined, 'Basic ' + revocable, 'Bearer ' + '0'.repeat(64),
      'Bearer ' + revocable, 'Bearer ' + expiring]) {
      expect(await authenticateToken(pool, authorization)).toBeUndefined()
    }
  })

  it('資料庫拒絕空班級清單及未符合 SHA-256 格式的資料', async () => {
    const insert = `INSERT INTO ppt_web_state.mcp_tokens (token_id, token_hash, label, class_ids)
      VALUES ('2e8862ed-bb6b-4c6d-b600-e1cbc6b5439b', $1, '無效權杖', $2)`
    for (const inputs of [['0'.repeat(64), []], ['0'.repeat(64), ['']], ['0'.repeat(64), [null]], ['token', ['甲']]]) {
      await expect(pool.query(insert, inputs)).rejects.toMatchObject({ code: '23514' })
    }
  })
})
