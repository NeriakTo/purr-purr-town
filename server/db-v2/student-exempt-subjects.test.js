import { expect, test } from 'vitest'
import { definitions, projectors } from '../../src/revamp/ops/index.js'
import { authorizeAgent } from './test-support/agent.js'
import { studentRow } from './test-support/class-student-group.js'
import { addClass, submit } from './test-support/operations.js'
import { agentSubmitAs, connectAsRole } from './test-support/roles.js'
import { commitOperation, createTask, operation } from './test-support/schoolwork.js'
import { submissionRow } from './test-support/submissions.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { undo } from './test-support/undo.js'

const type = 'student.set_exempt_subjects'
const setSubjects = ({ classId, studentId }, subjects, rev = 1) =>
  operation(classId, type, { student_id: studentId, subjects }, { rev })
const invalidSubjects = [
  ['國語', '國語'], [''], Array.from({ length: 51 }, (_, index) => '合成科目' + index), ['科'.repeat(51)], [12],
]

test('操作層驗證不用交的科目並預估整份取代', () => {
  const definition = definitions.find(entry => entry.type === type)
  const student_id = '測試01'
  const subjects = ['合成科目甲', '國語']
  const input = { student_id, subjects }
  expect(definition.prepare(input)).toEqual({ payload: input, expect: 'auto' })
  expect(projectors[type]({ payload: input }, () => ({ exempt_subjects: ['數學'] }))).toEqual([
    { entity: 'student', key: { student_id }, value: { exempt_subjects: subjects } },
  ])
  expect(definition.prepare({ student_id, subjects: [] })).toEqual({ payload: { student_id, subjects: [] }, expect: 'auto' })
  for (const invalid of invalidSubjects) {
    expect(() => definition.prepare({ student_id, subjects: invalid })).toThrow()
  }
})

describeDatabase('學生不用交的科目', () => {
  const database = useTestDatabase()

  test('整份取代與清空的收據只列科目前後值，已發作業的狀態保留', async () => {
    const { client } = database()
    const target = await addClass(client)
    const { classId, studentId } = target
    await client.query("UPDATE ppt.students SET name = '測試01' WHERE class_id = $1", [classId])
    const publish = async () => {
      const op = createTask(classId, { title: '合成作業', subject: '國語' })
      await commitOperation(client, op)
      return { ...target, taskId: op.payload.task_id }
    }
    const before = await publish()
    const versions = [['國語', '合成科目甲'], ['數學'], []]
    for (const [index, subjects] of versions.entries()) {
      const rev = index + 1
      const op = setSubjects(target, subjects, rev)
      const receipt = await commitOperation(client, op)
      expect(receipt.changes).toEqual([{
        entity: 'student', key: { student_id: studentId }, prev_rev: rev, rev: rev + 1, last_op_id: op.op_id,
        prev_value: { exempt_subjects: versions[index - 1] ?? [] }, value: { exempt_subjects: subjects },
      }])
      expect((await studentRow(client, target)).exempt_subjects).toEqual(subjects)
      expect((await submissionRow(client, await publish())).status).toEqual(index === 0 ? 'exempt' : 'pending')
    }
    expect((await submissionRow(client, before)).status).toEqual('pending')
    const noop = await commitOperation(client, setSubjects(target, [], 4))
    expect(noop.result.noop).toEqual(true)
    expect(noop.changes.map(change => change.rev)).toEqual([4])
  })

  test('驗證科目格式、版本、班級與角色，並拒絕單筆撤銷', async () => {
    const db = database()
    const { client } = db
    const target = await addClass(client)
    const otherClass = await addClass(client)
    const archived = await addClass(client, { status: 'archived' })
    const baseline = await studentRow(client, target)
    const extra = setSubjects(target, [])
    extra.payload.extra = true
    const missing = setSubjects(target, [])
    delete missing.expect
    const cases = [
      ...invalidSubjects.map(subjects => [setSubjects(target, subjects), 'INVALID_PAYLOAD']),
      [extra, 'INVALID_PAYLOAD'], [missing, 'INVALID_PAYLOAD'],
      [setSubjects(target, [], 2), 'STALE_STATE'],
      [setSubjects({ ...target, studentId: otherClass.studentId }, []), 'NOT_FOUND'],
      [setSubjects(archived, []), 'CLASS_ARCHIVED'],
    ]
    for (const [op, code] of cases) {
      const receipt = await submit(client, op)
      expect([receipt.status, receipt.code, receipt.changes]).toEqual(['rejected', code, []])
      expect(await submit(client, op)).toEqual({ ...receipt, replayed: true })
    }
    expect(await studentRow(client, target)).toEqual(baseline)
    await authorizeAgent(client, target.classId)
    const agent = await connectAsRole(db, 'ppt_agent')
    try {
      const { receipts } = await agentSubmitAs(agent, target.classId, [setSubjects(target, ['國語'])])
      expect(receipts.map(receipt => [receipt.status, receipt.code])).toEqual([['rejected', 'FORBIDDEN_ROLE']])
    } finally {
      await agent.end()
    }
    const op = setSubjects(target, ['國語'])
    await commitOperation(client, op)
    const receipt = await submit(client, undo(target.classId, op.op_id))
    expect([receipt.status, receipt.code, receipt.changes]).toEqual(['rejected', 'NOT_UNDOABLE', []])
    expect((await studentRow(client, target)).exempt_subjects).toEqual(['國語'])
  })
})
