import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { agentSubmit, authorizeAgent } from './test-support/agent.js'
import {
  changeRound, correctionRow, createRound, requireRound, setEnrollment, taipeiDayOffset,
} from './test-support/correction-rounds.js'
import { addClass, submit } from './test-support/operations.js'
import { commitOperation, voidTask } from './test-support/schoolwork.js'
import { assignTask, markSubmission } from './test-support/submission-flow.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { undo } from './test-support/undo.js'
import { rejectUndoWithoutChanges } from './test-support/undo-ledger.js'

const homeStudy = { reason: 'home_study' }
const mixedEnrollment = ['enrolled', 'home_study', 'enrolled']

async function publish(client, group) {
  return assignTask(client, group, { title: '合成作業' })
}

async function submissions(client, { classId, taskId }) {
  const { rows } = await client.query(`
    SELECT s.student_id, s.status, s.assignment_active
    FROM ppt.submissions s JOIN ppt.students p USING (class_id, student_id)
    WHERE s.class_id = $1 AND s.task_id = $2 ORDER BY p.seat_number
  `, [classId, taskId])
  return rows
}

async function expectHomeStudyRejection(client, target) {
  const receipt = await rejectUndoWithoutChanges(client, requireRound(target), 'INVALID_TRANSITION')
  expect(receipt.current).toEqual(homeStudy)
}

async function expectOnlyEnrolledRounds(client, { classId, taskId, studentIds }) {
  const { rows } = await client.query(`
    SELECT c.student_id FROM ppt.corrections c JOIN ppt.students s USING (class_id, student_id)
    WHERE c.class_id = $1 AND c.task_id = $2 ORDER BY s.seat_number
  `, [classId, taskId])
  expect(rows).toEqual([{ student_id: studentIds[0] }, { student_id: studentIds[2] }])
}

async function expectRound(client, target, status, rev, { round = 1, basis = rev } = {}) {
  const row = await correctionRow(client, target)
  expect({ status: row.status, rev: row.rev, basis_rev: row.basis_rev, round: row.round })
    .toEqual({ status, rev, basis_rev: basis, round })
}

describeDatabase('在家自學與記訂正', () => {
  const database = useTestDatabase()

  test('在家自學有舊的有效繳交列也拒絕記訂正', async () => {
    const { client } = database()
    const target = await publish(client, await addClass(client, { students: ['enrolled', 'enrolled'] }))
    await setEnrollment(client, target, 'home_study')
    expect(await submissions(client, target)).toEqual(target.studentIds.map(student_id => ({
      student_id, status: 'pending', assignment_active: true,
    })))
    await expectHomeStudyRejection(client, target)
  })

  test('在家自學沒有繳交列也拒絕記訂正', async () => {
    const { client } = database()
    const target = await publish(client, await addClass(client, { students: ['home_study', 'enrolled'] }))
    expect(await submissions(client, target)).toEqual([
      { student_id: target.studentIds[1], status: 'pending', assignment_active: true },
    ])
    await expectHomeStudyRejection(client, target)
  })

  test('在家自學的拒絕原因優先於請假', async () => {
    const { client } = database()
    const target = await publish(client, await addClass(client))
    await markSubmission(client, target, 'leave')
    await setEnrollment(client, target, 'home_study')
    expect(await submissions(client, target)).toEqual([
      { student_id: target.studentId, status: 'leave', assignment_active: true },
    ])
    await expectHomeStudyRejection(client, target)
  })

  test('在家自學且作業作廢時優先回 ENTITY_INACTIVE', async () => {
    const { client } = database()
    const target = await publish(client, await addClass(client, { students: ['home_study', 'enrolled'] }))
    await commitOperation(client, voidTask(target.classId, target.taskId, false))
    const receipt = await rejectUndoWithoutChanges(client, requireRound(target), 'ENTITY_INACTIVE')
    expect(receipt).not.toHaveProperty('current')
  })

  test('老師逐筆提交混合名單時只有在學學生成立', async () => {
    const { client } = database()
    const target = await publish(client, await addClass(client, { students: mixedEnrollment }))
    const codes = []
    for (const studentId of target.studentIds) {
      const receipt = await submit(client, requireRound({ ...target, studentId }))
      codes.push(receipt.code)
    }
    expect(codes).toEqual(['OK', 'INVALID_TRANSITION', 'OK'])
    await expectOnlyEnrolledRounds(client, target)
  })

  test('小野整批提交混合名單時只有在學學生成立', async () => {
    const { client } = database()
    const target = await publish(client, await addClass(client, { students: mixedEnrollment }))
    await authorizeAgent(client, target.classId)
    const ops = target.studentIds.map(studentId => {
      const { op_id, type, payload } = requireRound({ ...target, studentId })
      return { op_id, type, payload }
    })
    const { receipts } = await agentSubmit(client, target.classId, ops)
    expect(receipts.map(({ status }) => status)).toEqual(['committed', 'rejected', 'committed'])
    expect(receipts.map(({ code }) => code)).toEqual(['OK', 'INVALID_TRANSITION', 'OK'])
    expect(receipts[1].current).toEqual(homeStudy)
    await expectOnlyEnrolledRounds(client, target)
  })

  test('改為在家自學後仍可處理既有訂正與撤銷記訂正', async () => {
    const { client } = database()
    const group = await addClass(client)
    const first = await createRound(client, await publish(client, group))
    const second = await createRound(client, await publish(client, group))
    await setEnrollment(client, group, 'home_study')
    await expectRound(client, first, 'required', 1)
    await expectRound(client, second, 'required', 1)

    await commitOperation(client, changeRound(first, 'mark_returned', { rev: 1 }))
    await expectRound(client, first, 'returned', 2)
    const dueOn = await taipeiDayOffset(client, 1)
    await commitOperation(client, changeRound(first, 'set_due', { rev: 2 }, { due_on: dueOn }))
    await expectRound(client, first, 'returned', 3)
    expect((await correctionRow(client, first)).due_on).toBe(dueOn)
    await commitOperation(client, changeRound(first, 'confirm', { rev: 3 }))
    await expectRound(client, first, 'confirmed', 4)

    const next = { ...first, correctionId: randomUUID() }
    await commitOperation(client, changeRound(first, 'redo', { rev: 4 }, { next_correction_id: next.correctionId }))
    await expectRound(client, first, 'redo', 5)
    await expectRound(client, next, 'required', 1, { round: 2 })
    await commitOperation(client, undo(second.classId, second.created.op_id))
    await expectRound(client, second, 'cancelled', 2, { basis: 0 })
  })
})
