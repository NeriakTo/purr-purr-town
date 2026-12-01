import { expect, test } from 'vitest'
import { expectedFields } from '../../src/revamp/comments/comment-assessment.test-helper.js'
import { operation } from '../db-v2/test-support/schoolwork.js'
import { describeDatabase } from '../db-v2/test-support/suite.js'
import { createTestClass } from './test-support/fixtures.js'
import { sendOps } from './test-support/ops.js'
import { sendRead, useReadFixtures } from './test-support/read.js'

describeDatabase('正式評量讀取', () => {
  const fixture = useReadFixtures()
  test('正式送件、全量、增量與備份回同班評量，鄰班不帶，後續設定一併讀取', async () => {
    const f = fixture()
    const { classId, studentId } = f.target
    const neighbor = await createTestClass(f.client, { owner: f.teacher })
    for (const target of [f.target, neighbor]) {
      await f.client.query('UPDATE ppt.students SET name = $2 WHERE class_id = $1', [target.classId, '測試01'])
    }
    const key = { student_id: studentId, semester: '114-1' }
    const save = (type, payload, version = { rev: 0 }) =>
      sendOps(f, { v: 1, class_id: classId, ops: [operation(classId, type, payload, version)] })
    const read = async (endpoint, request = {}) => {
      const response = await sendRead(f, endpoint, { class_id: classId, ...request })
      expect(response.statusCode).toBe(200)
      return response.json()
    }
    const selected = data => data.rows.filter(row => row.entity === 'comment_assessment')
    const school = { grade: 6, classNum: 30 }
    const first = await save('comment_assessment.save', { ...key, ...expectedFields })
    expect(first.json().receipts).toMatchObject([{ status: 'committed' }])
    const { class_seq: prior } = first.json()
    const expected = { entity: 'comment_assessment', key, rev: 1, value: expectedFields }
    expect(selected(await read('state'))).toEqual([expected])
    expect(selected(await read('export'))).toEqual([expected])
    expect(selected(await read('state', { class_id: neighbor.classId }))).toEqual([])
    const rating = { respect_1: '' }
    expect((await save('comment_assessment.save', { ...key, ...rating }, { rev: 1 })).json().receipts)
      .toMatchObject([{ status: 'committed', changes: [{ value: rating }] }])
    expect((await save('setting.set', { key: 'schoolCommentClass', value: school })).json().receipts)
      .toMatchObject([{ status: 'committed' }])
    const delta = await read('changes', { since_seq: prior })
    expect(delta.full).toBe(false)
    expect(selected(delta)).toEqual([{ ...expected, rev: 2, value: { ...expectedFields, ...rating } }])
    expect(delta.rows).toContainEqual({ entity: 'setting', key: { key: 'schoolCommentClass' }, rev: 1, value: { value: school } })
    expect(selected(await read('changes', { since_seq: delta.class_seq }))).toEqual([])
  })

  test('正式送件接受 63 KiB 待送上限，保留 64 KiB HTTP 與 SQL 封套邊界', async () => {
    const f = fixture()
    const { classId, studentId } = f.target
    await f.client.query('UPDATE ppt.students SET name = $2 WHERE class_id = $1', [classId, '測試01'])
    const save = group_activity => sendOps(f, {
      v: 1, class_id: classId, ops: [operation(classId, 'comment_assessment.save',
        { student_id: studentId, semester: '115-1', group_activity }, { rev: 0 })],
    })
    const empty = Buffer.byteLength(JSON.stringify({ student_id: studentId, semester: '115-1', group_activity: '' }))
    const webLimit = '測'.repeat(10000) + 'x'.repeat(64 * 1024 - empty - 30000)
    expect((await save(webLimit + 'x')).json()).toEqual({ error: { code: 'BAD_ENVELOPE' } })
    expect((await save(webLimit)).json().receipts).toMatchObject([{ status: 'retry', code: 'BAD_ENVELOPE' }])
    const fit = webLimit.slice(0, -1024)
    const accepted = await save(fit)
    expect(accepted.statusCode).toBe(200)
    const [receipt] = accepted.json().receipts
    expect(receipt).toMatchObject({ status: 'committed', code: 'OK' })
    expect(receipt.changes[0].value.group_activity === fit).toBe(true)
  })
})
