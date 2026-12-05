import { randomUUID } from 'node:crypto'
import { beforeAll, expect, it } from 'vitest'
import { install as installWebState } from '../v2/install.js'
import { authorizeAgent } from './test-support/agent.js'
import { revokeViewAuthorization, withViewRole } from './test-support/agent-views.js'
import { addClass } from './test-support/operations.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const list = 'SELECT * FROM ppt_agent.mcp_list_classes($1)'
const read = 'SELECT * FROM ppt_agent.mcp_read_comments($1, $2, $3, $4, $5, $6, $7)'
const visibleHash = 'a'.repeat(64)
const hiddenHash = 'b'.repeat(64)
const expiredHash = 'c'.repeat(64)
const revokedHash = 'd'.repeat(64)
const wrongHash = 'e'.repeat(64)
const semester = '115-1'

describeDatabase('小野評語固定讀取函式', () => {
  const database = useTestDatabase()

  function web(check) {
    return withViewRole(database(), 'ppt_web', check)
  }

  beforeAll(async () => {
    const { client } = database()
    await withViewRole(database(), 'ppt_owner', installWebState)
    await addClass(client, { classId: 'visible', students: [] })
    await addClass(client, { classId: 'hidden', students: [] })
    await addClass(client, { classId: 'calendar', students: [] })
    await authorizeAgent(client, 'visible')
    await authorizeAgent(client, 'calendar')
    for (const [hash, classes, expired, revoked] of [
      [visibleHash, ['visible', 'hidden', 'calendar', 'unknown'], false, false],
      [hiddenHash, ['hidden'], false, false],
      [expiredHash, ['visible'], true, false],
      [revokedHash, ['visible'], false, true],
    ]) {
      await client.query(`
        INSERT INTO ppt_web_state.mcp_tokens (token_id, token_hash, label, class_ids, expires_at, revoked_at)
        VALUES ($1, $2, '合成權杖', $3, CASE WHEN $4 THEN now() END, CASE WHEN $5 THEN now() END)
      `, [randomUUID(), hash, classes, expired, revoked])
    }
    await client.query(`
      UPDATE ppt.classes SET name = '甲班', school_year = '115' WHERE class_id = 'visible';
      INSERT INTO ppt.students (class_id, student_id, seat_number, name, enrollment_status)
      VALUES ('visible', 'b', 1, '學生乙', 'enrolled'), ('visible', 'a', 1, '學生甲', 'enrolled'),
             ('visible', 'c', NULL, '學生丙', 'enrolled'), ('visible', 'd', NULL, '學生丁', 'enrolled'),
             ('visible', 'e', 2, '轉出生', 'transferred'), ('visible', 'f', 3, '在家自學生', 'home_study');
      INSERT INTO ppt.accounts (class_id, student_id)
      SELECT class_id, student_id FROM ppt.students WHERE class_id = 'visible';
      INSERT INTO ppt.settings_entries (class_id, key, value)
      VALUES ('visible', 'currentSemester', '"114-2"');
      INSERT INTO ppt.comments (class_id, student_id, semester, observation, comment, motto, locked_comment, suggestion, last_op_id)
      VALUES ('visible', 'a', '115-1', '觀察紀錄', '正式評語', '正式箴言', 'true',
                '{"comment":"建議評語","motto":"建議箴言","request_op_id":"瓦力稿"}', '評語操作'),
             ('visible', 'b', '114-1', '', '', '', 'false', NULL, NULL),
             ('visible', 'e', '115-1', '', '', '', 'false', '{"op_id":"小野稿","request_op_id":"舊值"}', NULL),
             ('visible', 'a', '錯誤學期', '', '', '', 'false', NULL, NULL);
      INSERT INTO ppt.comment_assessments (class_id, student_id, semester, fields, last_op_id)
      VALUES ('visible', 'a', '116-1', '{"group_activity":"活動"}', '成績操作');
    `)
  })

  it('班級取雙重授權交集，可用學期包含設定、已存評語及學習表現，無設定時回臺灣當期', async () => {
    const { rows: [{ current_term }] } = await database().client.query(
      "SELECT ppt.semester_at((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei')::date) AS current_term",
    )
    await web(async client => {
      expect((await client.query(list, [visibleHash])).rows).toEqual([
        { class_id: 'calendar', name: null, school_year: null, status: 'active', current_semester: current_term, semesters: [current_term] },
        { class_id: 'visible', name: '甲班', school_year: '115', status: 'active', current_semester: '114-2', semesters: ['116-1', '115-1', '114-2', '114-1'] },
      ])
      expect((await client.query(list, [hiddenHash])).rows).toEqual([])
    })
  })

  it('跨班與撤權使用同一錯誤，撤權後也立即從班級清單消失', async () => {
    await authorizeAgent(database().client, 'hidden')
    try {
      await web(async client => {
        const request = ['hidden', semester, null, null, null, 1]
        await expect(client.query(read, [hiddenHash, 'visible', ...request.slice(1)])).rejects.toMatchObject({ code: '42501', message: 'MCP_CLASS_FORBIDDEN' })
        expect((await client.query(list, [hiddenHash])).rows).toHaveLength(1)
        await revokeViewAuthorization(database().client, 'hidden')
        expect((await client.query(list, [hiddenHash])).rows).toEqual([])
        await expect(client.query(read, [hiddenHash, ...request])).rejects.toMatchObject({ code: '42501', message: 'MCP_CLASS_FORBIDDEN' })
      })
    } finally {
      await revokeViewAuthorization(database().client, 'hidden')
    }
  })

  it('錯誤、到期與撤銷的雜湊皆無法執行讀取', async () => {
    await web(async client => {
      for (const hash of [wrongHash, expiredHash, revokedHash]) {
        await expect(client.query(list, [hash])).rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
        await expect(client.query(read, [hash, 'visible', semester, null, null, null, 1]))
          .rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
      }
    })
  })

  it('逐頁涵蓋同座號與空座號的在籍學生，單人照實回傳轉出與原名，無評語補預設', async () => {
    await web(async client => {
      const base = [visibleHash, 'visible', semester]
      const rows = []
      for (let index = 0; index < 4; index++) {
        const previous = rows.at(-1)
        const page = await client.query(read, [...base, null, previous?.seat_number ?? null, previous?.student_id ?? null, 1])
        expect(page.rows).toHaveLength(1)
        rows.push(page.rows[0])
      }
      expect(rows.map(row => row.student_id)).toEqual(['a', 'b', 'c', 'd'])
      expect((await client.query(read, [...base, null, null, 'd', 1])).rows).toEqual([])
      expect(rows[0]).toEqual({
        class_id: 'visible', student_id: 'a', seat_number: 1, name: '學生甲', enrollment_status: 'enrolled',
        semester, observation: '觀察紀錄', comment: '正式評語', motto: '正式箴言', locked_comment: true, locked_motto: false,
        suggestion_comment: '建議評語', suggestion_motto: '建議箴言', suggestion_id: '瓦力稿', rev: 1, last_op_id: '評語操作',
      })
      expect(rows[1]).toEqual({
        class_id: 'visible', student_id: 'b', seat_number: 1, name: '學生乙', enrollment_status: 'enrolled',
        semester, observation: '', comment: '', motto: '', locked_comment: false, locked_motto: false,
        suggestion_comment: null, suggestion_motto: null, suggestion_id: null, rev: 0, last_op_id: null,
      })
      expect((await client.query(read, [...base, 'e', null, null, 100])).rows).toMatchObject([
        { student_id: 'e', name: '轉出生', enrollment_status: 'transferred', suggestion_id: '小野稿' },
      ])
      expect((await client.query(read, [...base, 'unknown', null, null, 100])).rows).toEqual([])
    })
  })

  it('學期格式及每頁 1 至 100 筆由資料庫強制驗證', async () => {
    await web(async client => {
      const base = [visibleHash, 'visible']
      for (const invalid of [null, '115-3', '1-1', '0115-1', '115-1\n']) {
        await expect(client.query(read, [...base, invalid, null, null, null, 1]))
          .rejects.toMatchObject({ code: '22023', message: 'MCP_INVALID_SEMESTER' })
      }
      for (const invalid of [null, 0, 101]) {
        await expect(client.query(read, [...base, semester, null, null, null, invalid]))
          .rejects.toMatchObject({ code: '22023', message: 'MCP_INVALID_LIMIT' })
      }
      expect((await client.query(read, [...base, '99-2', null, null, null, 100])).rows).toHaveLength(4)
    })
  })
})
