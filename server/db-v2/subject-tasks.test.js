import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { definitions, projectors } from '../../src/revamp/ops/index.js'
import { queryStudentRows } from '../v2/read/classroom-rows.js'
import { queryTaskRows } from '../v2/read/schoolwork-rows.js'
import { addClass, submit } from './test-support/operations.js'
import { createTask, updateTask } from './test-support/schoolwork.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const taskCreate = definitions.find(({ type }) => type === 'task.create')
const taskFields = { title: '合成練習', task_type: '作業', published_on: '2026-11-21', due_on: '2026-11-22' }
const invalidSubjects = ['', null, 123, '科'.repeat(51)]

test('操作層只在建立作業時保存有效科目', () => {
  const taskId = randomUUID()
  const input = { ...taskFields, assignee_ids: ['測試01'] }
  expect(taskCreate.prepare({ ...input, subject: '國語' }, { randomUUID: () => taskId })).toEqual({
    payload: { task_id: taskId, ...input, subject: '國語' },
  })
  for (const subject of invalidSubjects) {
    expect(() => taskCreate.prepare({ ...input, subject }, { randomUUID: () => taskId })).toThrow()
  }
  const taskUpdate = definitions.find(({ type }) => type === 'task.update')
  expect(taskUpdate.prepare({ task_id: taskId, title: input.title, subject: '國語' })).toEqual({
    payload: { task_id: taskId, title: input.title }, expect: 'auto',
  })
})

describeDatabase('發布作業的科目', () => {
  const database = useTestDatabase()

  test('同一班的伺服器收據、同步列與前端預估逐列一致', async () => {
    const { client } = database()
    const { classId, studentIds: [first, second, third, home, fifth] } = await addClass(client, {
      students: ['enrolled', 'enrolled', 'enrolled', 'home_study', 'enrolled'],
    })
    await client.query(`
      UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0')
      WHERE class_id = $1
    `, [classId])
    for (const [studentId, subjects] of [[first, ['國語']], [second, ['國語', '合成科目']], [third, ['數學']], [home, ['國語']]]) {
      await client.query('UPDATE ppt.students SET exempt_subjects = $3 WHERE class_id = $1 AND student_id = $2',
        [classId, studentId, JSON.stringify(subjects)])
    }
    const rules = [{ keyword: '合成練習', taskType: '作業' }]
    await client.query('UPDATE ppt.students SET exempt_rules = $3 WHERE class_id = $1 AND student_id = $2',
      [classId, fifth, JSON.stringify(rules)])
    const roster = new Map((await queryStudentRows(client, classId)).map(row => [row.key.student_id, row.value]))
    expect(roster.get(fifth).exempt_rules).toEqual(rules)
    const enrolled = [first, second, third, fifth]
    const expectedRows = []
    for (const { subject, assignees, statuses } of [
      { subject: '國語', statuses: ['exempt', 'exempt', 'pending', 'pending'] },
      { subject: '數學', statuses: ['pending', 'pending', 'exempt', 'pending'] },
      { statuses: ['pending', 'pending', 'pending', 'pending'] },
      { subject: '國語', assignees: [second, third, fifth], statuses: ['exempt', 'pending', 'pending'] },
      { subject: '國', statuses: ['pending', 'pending', 'pending', 'pending'] },
    ]) {
      const subjectField = subject === undefined ? {} : { subject }
      const op = createTask(classId, { ...taskFields, ...subjectField, ...(assignees && { assignee_ids: assignees }) })
      const taskKey = { task_id: op.payload.task_id }
      const value = { ...taskFields, page_text: null, semester: '115-1', voided: false, ...subjectField }
      const receipt = await submit(client, op)
      expect([receipt.status, receipt.code]).toEqual(['committed', 'OK'])
      const expected = [{ entity: 'task', key: taskKey, value },
        ...(assignees ?? enrolled).map((student_id, index) => ({
          entity: 'submission', key: { ...taskKey, student_id },
          value: { status: statuses[index], assignment_active: true },
        }))]
      expect(receipt.changes).toEqual(expected.map(({ entity, key, value }) => ({
        entity, key, value, prev_value: null, prev_rev: 0, rev: 1, last_op_id: op.op_id,
        ...(entity === 'submission' && { prev_basis_rev: 0, basis_rev: 1 }),
      })))
      const frontOp = { ...op, payload: { ...op.payload, assignee_ids: assignees ?? enrolled } }
      expect(projectors['task.create'](frontOp, (entity, key) =>
        entity === 'student' ? roster.get(key.student_id) : undefined)).toEqual(expected)
      expectedRows.push({ entity: 'task', key: taskKey, rev: 1, value })
    }
    const byId = (a, b) => a.key.task_id.localeCompare(b.key.task_id)
    expect((await queryTaskRows(client, classId)).sort(byId)).toEqual(expectedRows.sort(byId))
  })

  test('建立驗科目長度與類型，發布後拒收科目更新', async () => {
    const { client } = database()
    const { classId } = await addClass(client)
    const published = createTask(classId, { ...taskFields, subject: '科'.repeat(50) })
    const receipt = await submit(client, published)
    expect([receipt.status, receipt.code]).toEqual(['committed', 'OK'])
    for (const op of [
      ...invalidSubjects.map(subject => createTask(classId, { ...taskFields, subject })),
      updateTask(classId, published.payload.task_id, { title: '合成改名', subject: '數學' }),
    ]) {
      const rejected = await submit(client, op)
      expect([rejected.status, rejected.code, rejected.changes]).toEqual(['rejected', 'INVALID_PAYLOAD', []])
    }
  })
})
