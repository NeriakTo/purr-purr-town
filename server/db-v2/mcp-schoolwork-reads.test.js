import { randomUUID } from 'node:crypto'
import { beforeAll, expect, it } from 'vitest'
import { install as installWebState } from '../v2/install.js'
import { authorizeAgent } from './test-support/agent.js'
import { withViewRole } from './test-support/agent-views.js'
import { propose } from './test-support/confirmations.js'
import { addImportedEffect } from './test-support/legacy-effects.js'
import { addClass } from './test-support/operations.js'
import { commitOperation, createTask, saveRule } from './test-support/schoolwork.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const hash = 'f'.repeat(64)
const queries = {
  students: 'SELECT * FROM ppt_agent.mcp_get_students($1, $2, $3, $4, $5)',
  rules: 'SELECT * FROM ppt_agent.mcp_get_rules($1, $2, $3, $4)',
  submissions: 'SELECT * FROM ppt_agent.mcp_get_tasks_and_submissions($1, $2, $3, $4, $5)',
}

describeDatabase('小野名冊、規則及作業讀取', () => {
  const database = useTestDatabase()
  const classId = '合成班'
  let students
  let taskId
  let ruleId

  beforeAll(async () => {
    const { client } = database()
    await withViewRole(database(), 'ppt_owner', installWebState)
    const fixture = await addClass(client, { classId, students: ['enrolled', 'enrolled', 'transferred'] })
    students = fixture.studentIds
    await authorizeAgent(client, classId)
    await addClass(client, { classId: '僅權杖' })
    await addClass(client, { classId: '僅班級' })
    await authorizeAgent(client, '僅班級')
    await client.query(`
      INSERT INTO ppt_web_state.mcp_tokens(token_id, token_hash, label, class_ids)
      VALUES ($1, $2, '合成權杖', $3)
    `, [randomUUID(), hash, [classId, '僅權杖']])
    const rule = saveRule(classId, { name: '手動規則', amount: 12 })
    ruleId = rule.payload.rule_id
    await commitOperation(client, rule)
    await commitOperation(client, saveRule(classId, { ...rule.payload, amount: 18 }, 1))
    await commitOperation(client, saveRule(classId, { kind: 'event', event: 'submission.missing', amount: -6 }))
    const task = createTask(classId)
    taskId = task.payload.task_id
    await commitOperation(client, task)
    await commitOperation(client, propose({ ...fixture, taskId }, 'on_time'))
    await addImportedEffect(client, { classId, taskId, studentId: students[1] })
  })

  it('班級清單回班級狀態與臺灣當期', async () => {
    await withViewRole(database(), 'ppt_web', async client => {
      const { rows: [row] } = await client.query('SELECT * FROM ppt_agent.mcp_list_classes($1)', [hash])
      expect(row).toMatchObject({ class_id: classId, status: 'active', current_semester: expect.stringMatching(/^\d{2,3}-[12]$/) })
      expect(row.semesters).toContain(row.current_semester)
    })
  })

  it('名冊逐頁含座號姓名在籍及分組且保留轉出生', async () => {
    await withViewRole(database(), 'ppt_web', async client => {
      const first = await client.query(queries.students, [hash, classId, null, null, 2])
      expect(first.rows).toEqual(students.slice(0, 2).map((student_id, index) => ({
        student_id, seat_number: index + 1, name: (index + 1) + '號村民', enrollment_status: 'enrolled', group_key: null,
      })))
      const second = await client.query(queries.students, [hash, classId, 2, students[1], 2])
      expect(second.rows).toEqual([{
        student_id: students[2], seat_number: 3, name: '3號村民', enrollment_status: 'transferred', group_key: null,
      }])
    })
  })

  it('只回手動規則及現行點數和版本', async () => {
    await withViewRole(database(), 'ppt_web', async client => {
      const page = await client.query(queries.rules, [hash, classId, null, 1])
      expect(page.rows).toEqual([{ rule_id: ruleId, name: '手動規則', enabled: true, amount: '18', rev: 2 }])
      expect((await client.query(queries.rules, [hash, classId, ruleId, 1])).rows).toEqual([])
    })
  })

  it('繳交逐頁含作業期限、版控、待審提議及未裁決效果', async () => {
    await withViewRole(database(), 'ppt_web', async client => {
      const [first, last] = [...students.slice(0, 2)].sort()
      const makeRow = student_id => ({
        task_id: taskId, title: '測試作業', task_status: 'active', due_on: '2026-11-22',
        student_id, status: 'pending', rev: 1, last_op_id: expect.any(String),
        has_pending_proposal: student_id === students[0],
        has_unresolved_legacy_effect: student_id === students[1],
      })
      expect((await client.query(queries.submissions, [hash, classId, null, null, 1])).rows).toEqual([makeRow(first)])
      expect((await client.query(queries.submissions, [hash, classId, taskId, first, 1])).rows).toEqual([makeRow(last)])
    })
  })

  it('三支讀取都拒絕單邊授權、錯誤權杖及超頁上限', async () => {
    await withViewRole(database(), 'ppt_web', async client => {
      for (const [key, query] of Object.entries(queries)) {
        const marker = key === 'rules' ? [null] : [null, null]
        for (const classId of ['僅權杖', '僅班級']) {
          await expect(client.query(query, [hash, classId, ...marker, 1]))
            .rejects.toMatchObject({ code: '42501', message: 'MCP_CLASS_FORBIDDEN' })
        }
        await expect(client.query(query, ['錯誤雜湊', classId, ...marker, 1]))
          .rejects.toMatchObject({ code: '42501', message: 'MCP_TOKEN_FORBIDDEN' })
        await expect(client.query(query, [hash, classId, ...marker, 101]))
          .rejects.toMatchObject({ code: '22023', message: 'MCP_INVALID_LIMIT' })
      }
    })
  })
})
