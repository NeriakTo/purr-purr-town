import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { adjustment } from '../db-v2/test-support/operations.js'
import { createTestClass, createTestSession, createTestTeacher } from './test-support/fixtures.js'
import { cancelViaHttp, lookupViaHttp } from './test-support/operation-http.js'
import { envelope, sendOps } from './test-support/ops.js'
import { sendRead, useReadFixtures } from './test-support/read.js'

const type = 'comment_quick_tags.save'
const subject = '綜合活動'
const tag = '測試私有標籤'

describe('教師帳號標籤 HTTP', () => {
  const fixture = useReadFixtures()

  test('同老師兩班共用、無班可讀、本文無法換所有者，各班流水遮去標籤', async () => {
    const context = fixture()
    const { target, client, teacher } = context
    const next = await createTestClass(client, { owner: teacher })
    const second = createTestTeacher()
    const stranger = await createTestSession(client, second.id, { expiresAt: new Date('2027-02-01') })
    const op = { op_id: randomUUID(), type, class_id: target.classId, payload: { subject, tags: [tag] }, expect: { rev: 0 } }
    const empty = await sendRead(context, 'classes', { teacher_id: teacher.id }, { token: stranger })
    expect(empty.json()).toMatchObject({ classes: [], comment_quick_tags: [] })
    const result = await sendOps(context, envelope(target.classId, [op]))
    const [committed] = result.json().receipts
    expect(committed).toMatchObject({ status: 'committed' })
    expect((await sendOps(context, envelope(target.classId, [op]))).json().receipts)
      .toEqual([{ ...committed, replayed: true }])
    const otherOp = adjustment(target)
    expect((await sendOps(context, envelope(target.classId, [otherOp]))).json().receipts)
      .toMatchObject([{ status: 'committed' }])
    const snapshot = (await sendRead(context, 'classes', { teacher_id: second.id })).json()
    expect(snapshot.classes.map(row => row.class_id).sort()).toEqual([target.classId, next.classId].sort())
    expect(snapshot.comment_quick_tags).toEqual([{ subject, tags: [tag], rev: 1, last_op_id: op.op_id }])
    await client.query('UPDATE ppt.class_ownership SET teacher_id = $2 WHERE class_id = $1', [target.classId, second.id])
    for (const [endpoint, payload] of [
      ['state', { class_id: target.classId }], ['changes', { class_id: target.classId, since_seq: 0 }],
      ['export', { class_id: target.classId }],
    ]) {
      const response = await sendRead(context, endpoint, payload, { token: stranger })
      expect(response.statusCode).toBe(200)
      expect(response.body).not.toContain(tag)
      expect(response.json()).not.toHaveProperty('comment_quick_tags')
      if (endpoint === 'state') expect(response.json().operations.items).toContainEqual(expect.objectContaining({
        type, op_id: op.op_id, payload: {}, class_seq: committed.class_seq,
      }))
      if (endpoint === 'changes' && !response.json().full) {
        expect(response.json().operations).toContainEqual(expect.objectContaining({ op_id: op.op_id, payload: {} }))
      }
    }
    const options = { app: context.makeApp({ config: { read: { pageSize: 1 } } }), token: stranger }
    const first = (await sendRead(context, 'state', { class_id: target.classId }, options)).json()
    expect(first.operations.items).toMatchObject([{ op_id: otherOp.op_id, payload: otherOp.payload }])
    const cursor = (await sendRead(context, 'state', { class_id: target.classId, cursor: first.operations.next }, options)).json()
    expect(cursor.items).toMatchObject([{ op_id: op.op_id, payload: {}, class_seq: committed.class_seq }])
    expect((await lookupViaHttp(context, [op.op_id], target.classId, options)).json().results)
      .toEqual([{ op_id: op.op_id, status: 'unknown' }])
    for (const response of [
      await cancelViaHttp(context, op.op_id, target.classId, options),
      await sendOps(context, envelope(target.classId, [op]), options),
    ]) {
      expect(response.body).not.toContain(tag)
      const { receipt, receipts } = response.json()
      expect(receipt ?? receipts[0]).toMatchObject({ code: 'OP_ID_REUSED' })
    }
    expect((await sendRead(context, 'classes', undefined, { token: stranger })).json().comment_quick_tags).toEqual([])
    expect((await sendRead(context, 'classes')).json().comment_quick_tags).toEqual(snapshot.comment_quick_tags)
  })

  test('代送認證、非法本文、別班及缺班沿用提交邊界', async () => {
    const context = fixture()
    const { client, teacher, target } = context
    const second = createTestTeacher()
    const strangerClass = await createTestClass(client, { owner: second })
    const relayKey = 'test-relay-'.repeat(3)
    const options = {
      app: context.makeApp({ config: { relayKey } }),
      headers: { 'x-ppt-relay-key': relayKey },
    }
    const op = { op_id: randomUUID(), type, class_id: target.classId,
      payload: { subject, tags: [tag] }, expect: { rev: 0 } }
    for (const classId of [strangerClass.classId, randomUUID()]) {
      const response = await sendOps(context, envelope(classId, [{ ...op, class_id: classId }]), options)
      expect(response.statusCode).toBe(403)
      expect(response.json()).toEqual({ error: { code: 'CLASS_FORBIDDEN' } })
    }
    const malformed = [
      { ...op.payload, teacher_id: teacher.id }, { ...op.payload, subject: '測試01' },
      { ...op.payload, tags: [1] }, { ...op.payload, tags: [tag, tag] },
    ].map(payload => ({ ...op, op_id: randomUUID(), payload }))
    const invalid = await sendOps(context, envelope(target.classId, malformed), options)
    expect(invalid.json().receipts.map(receipt => receipt.code)).toEqual(malformed.map(() => 'INVALID_PAYLOAD'))
    expect((await sendOps(context, envelope(target.classId, [op]), options)).json().receipts)
      .toMatchObject([{ status: 'committed' }])
    expect((await sendRead(context, 'classes', {}, options)).json().comment_quick_tags)
      .toEqual([{ subject, tags: [tag], rev: 1, last_op_id: op.op_id }])
  })
})
