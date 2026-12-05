import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { install as installWebSchema } from '../v2/install.js'
import { addOperationsViewFixture, listAgentViews, readAgentView, withViewRole } from './test-support/agent-views.js'
import { teacher } from './test-support/operations.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('檢視表與登入資料的隔離', () => {
  const database = useTestDatabase()

  it('拒讀網站密碼與三種權杖雜湊，任何檢視表都沒有憑證記號', async () => {
    const db = database()
    const { client } = db
    await client.query('SET ROLE ppt_owner')
    try {
      await installWebSchema(client)
    } finally {
      await client.query('RESET ROLE')
    }
    await client.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'))
    await client.query('GRANT SELECT (id, name, passcode_hash, created_at) ON public.teachers TO ppt_web')

    const passwordHash = 'FAKE-PASSCODE-HASH-FIXTURE'
    const legacyTokenHash = 'a'.repeat(64)
    const webTokenHash = 'b'.repeat(64)
    const mcpTokenHash = 'c'.repeat(64)
    await client.query('INSERT INTO public.teachers (id, name, passcode_hash) VALUES ($1, $2, $3)',
      [teacher.id, '測試老師', passwordHash])
    await client.query('INSERT INTO public.sessions (token_hash, teacher_id) VALUES ($1, $2)',
      [legacyTokenHash, teacher.id])
    await client.query('INSERT INTO ppt_web_state.sessions (token_hash, teacher_id, expires_at) VALUES ($1, $2, now())',
      [webTokenHash, teacher.id])
    const { classId, studentId } = await addOperationsViewFixture(db)
    await client.query(`
      INSERT INTO ppt.comments (class_id, student_id, semester, observation, comment, motto, suggestion)
      VALUES ($1, $2, '115-1', '合成觀察紀錄', '合成評語', '合成箴言', $3)
    `, [classId, studentId, { request_op_id: randomUUID(), comment: '舊稿評語', motto: '舊稿箴言' }])
    await client.query(`
      INSERT INTO ppt_web_state.mcp_tokens (token_id, token_hash, label, class_ids)
      VALUES ($1, $2, '合成權杖', $3)
    `, [randomUUID(), mcpTokenHash, [classId]])

    await withViewRole(db, 'ppt_agent', async agent => {
      for (const query of [
        'SELECT passcode_hash FROM public.teachers',
        'SELECT token_hash FROM public.sessions',
        'SELECT token_hash FROM ppt_web_state.sessions',
        'SELECT token_hash FROM ppt_web_state.mcp_tokens',
      ]) {
        await expect(agent.query(query), query).rejects.toMatchObject({ code: '42501' })
      }
      for (const view of await listAgentViews(agent)) {
        const rows = await readAgentView(agent, view, classId)
        expect(rows.length, view).toBeGreaterThan(0)
        for (const marker of [passwordHash, legacyTokenHash, webTokenHash, mcpTokenHash]) {
          expect(JSON.stringify(rows), view).not.toContain(marker)
        }
      }
    })
  })
})
