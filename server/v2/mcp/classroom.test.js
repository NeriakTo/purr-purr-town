import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass } from '../../db-v2/test-support/agent-fixtures.js'
import { openWebTestDatabase } from '../test-support/database.js'
import { queryAgentBatches } from '../read/agent-batches.js'
import { buildMcpApp } from './endpoint.js'
import { runTokenCommand } from './token-cli.js'
import { hashMcpToken } from './tokens.js'

const operation = (type, payload, rev) => ({
  op_id: randomUUID(), type, payload, ...(rev !== undefined && { expect: { rev } }),
})

describe.skipIf(!process.env.PPT_TEST_DATABASE_URL)('小野村莊讀寫', () => {
  let database
  beforeAll(async () => { database = await openWebTestDatabase() }, 15000)
  afterAll(async () => { await database?.close() }, 15000)

  async function fixture() {
    const { client } = database
    const target = await addAgentClass(client, 2)
    await client.query(
      "UPDATE ppt.students SET name = '測試' || lpad(seat_number::text, 2, '0') WHERE class_id = $1", [target.classId],
    )
    await client.query(
      "UPDATE ppt.classes SET name = '合成村莊', teacher = '合成村長', school_year = '115' WHERE class_id = $1",
      [target.classId],
    )
    const pool = database.createWebsitePool()
    let token
    await runTokenCommand(pool, ['issue', '--label', '合成村莊', '--class', target.classId], value => { token = value })
    const app = buildMcpApp({ pool })
    onTestFinished(() => app.close())

    async function call(name, args = {}) {
      const response = await app.inject({
        method: 'POST', url: '/mcp', headers: { authorization: 'Bearer ' + token },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name, arguments: { class_id: target.classId, ...args },
        } },
      })
      expect(response.statusCode).toBe(200)
      return response.json().result
    }

    async function sql(ops, callId = randomUUID()) {
      const { rows: [{ receipt }] } = await pool.query(
        'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS receipt',
        [hashMcpToken(token), target.classId, callId, JSON.stringify(ops)],
      )
      return receipt
    }

    return { ...target, client, call, sql }
  }

  test('MCP 可依序提交十一種村莊操作，接受老師可儲存的空值及座位物件', async () => {
    const f = await fixture()
    const [student_id, second] = f.studentIds
    const announcement_id = randomUUID()
    const ops = [
      operation('class.update_info', { name: '合成村莊', alias: '', teacher_name: '', school_year: '115' }, 1),
      operation('class.set_status', { status: 'archived' }, 2),
      operation('class.set_status', { status: 'active' }, 3),
      operation('student.add', { student_id: randomUUID(), name: '測試03', seat_number: 3 }),
      operation('student.update_profile', { student_id, name: '測試11', seat_number: 11, avatar: null }, 1),
      operation('student.set_enrollment', { student_id, enrollment_status: 'home_study' }, 2),
      operation('student.set_exempt_rules', { student_id, rules: [{ keyword: '合成規則', taskType: '合成類型' }] }, 3),
      operation('student.set_exempt_rules', { student_id, rules: [] }, 4),
      operation('group.save', { group_key: 'team', name: '合成小隊', leader_student_id: second }, 0),
      operation('group.assign_students', { items: [{ student_id, group_key: 'team', expect: { rev: 5 } }] }),
      operation('group.assign_students', { items: [{ student_id, group_key: 'unassigned', expect: { rev: 6 } }] }),
      operation('group.save', { group_key: 'team', name: '合成小隊', leader_student_id: null }, 1),
      operation('announcement.save', { announcement_id, text: '合成公告', color: '', rotation: -1.5 }, 0),
      operation('announcement.save', { announcement_id, text: '合成新公告' }, 1),
      operation('announcement.remove', { announcement_id }, 2),
      operation('seating.save', {
        rows: 2, cols: 2, view: 'teacher', seats: { '1_1': student_id },
        objects: { legacy: null, '1_2': { type: 'custom' } }, custom_objects: [false, 2, { name: '合成物件' }],
      }, 0),
      operation('seating.save', { rows: 2, cols: 2, view: 'teacher', seats: {}, objects: {}, custom_objects: [] }, 1),
    ]
    const response = await f.call('submit_operations', { call_id: randomUUID(), ops })
    expect(response.isError, response.content[0].text).toBeUndefined()
    expect(response.structuredContent.receipts.map(({ code }) => code)).toEqual(ops.map(() => 'OK'))
  })

  test('新增村民帶版本在工具層不落庫，在 SQL 層留下拒絕收據', async () => {
    const f = await fixture()
    const op = operation('student.add', { student_id: randomUUID(), name: '測試03', seat_number: 3 }, 0)
    const response = await f.call('submit_operations', { call_id: randomUUID(), ops: [op] })
    expect(response).toMatchObject({ isError: true, content: [{ text: '工具參數不合法' }] })
    const stored = () => f.client.query('SELECT code FROM ppt.operations WHERE op_id = $1', [op.op_id])
    expect((await stored()).rows).toEqual([])
    expect((await f.sql([op])).receipts).toMatchObject([{ code: 'INVALID_PAYLOAD' }])
    expect((await stored()).rows).toEqual([{ code: 'INVALID_PAYLOAD' }])
  })

  test('名冊、村莊、小隊、公告與座位表回傳版本及可再送回的欄位', async () => {
    const f = await fixture()
    const [student_id] = f.studentIds
    const announcement_id = randomUUID()
    const read = async (name, args) => {
      const result = await f.call(name, args)
      expect(result?.isError).toBeUndefined()
      return result?.structuredContent
    }
    const write = async ops => {
      const result = await f.call('submit_operations', { call_id: randomUUID(), ops })
      expect(result?.isError).toBeUndefined()
      expect(result.structuredContent.receipts.map(({ code }) => code)).toEqual(ops.map(() => 'OK'))
    }
    expect(await read('get_seating')).toEqual({ seating: [], next_cursor: null })
    const rules = [{ keyword: '合成免交', taskType: '合成類型' }]
    const seats = {
      rows: 2, cols: 2, view: 'teacher', seats: { '1_1': student_id },
      objects: { '1_2': 'custom-1', legacy: [false, null, 2] },
      custom_objects: [{ id: 'custom-1', name: '合成物件', icon: '⭐' }, '合成舊物件'],
    }
    await write([
      operation('student.set_exempt_rules', { student_id, rules }, 1),
      operation('group.save', { group_key: 'b', name: '合成小隊乙', leader_student_id: student_id }, 0),
      operation('group.save', { group_key: 'a', name: '合成小隊甲' }, 0),
      operation('announcement.save', { announcement_id, text: '合成公告', color: 'green', rotation: 12.5 }, 0),
      operation('seating.save', seats, 0),
    ])
    const roster = await read('get_students', { limit: 1 })
    expect(roster.students).toEqual([{
      student_id, seat_number: 1, name: '測試01', enrollment_status: 'enrolled', group_key: null,
      exempt_rules: rules, rev: 2, last_op_id: expect.any(String),
    }])
    expect((await read('get_students', { cursor: roster.next_cursor })).students)
      .toMatchObject([{ student_id: f.studentIds[1], seat_number: 2 }])
    const groups = await read('get_groups', { limit: 1 })
    expect(groups.groups).toEqual([{
      group_key: 'a', name: '合成小隊甲', leader_student_id: null, rev: 1, last_op_id: expect.any(String),
    }])
    expect((await read('get_groups', { cursor: groups.next_cursor })).groups)
      .toMatchObject([{ group_key: 'b', leader_student_id: student_id }])
    const { class_info: [info] } = await read('get_class_info')
    const { announcements: [announcement] } = await read('get_announcements')
    const { seating: [seating] } = await read('get_seating')
    expect(info).toEqual({
      class_id: f.classId, name: expect.any(String), alias: null, teacher_name: expect.any(String),
      school_year: expect.any(String), status: 'active', rev: 1, last_op_id: null,
    })
    expect(announcement).toEqual({
      announcement_id, text: '合成公告', color: 'green', rotation: '12.5',
      removed: false, rev: 1, last_op_id: expect.any(String),
    })
    expect(seating).toEqual({ ...seats, rev: 1, last_op_id: expect.any(String) })
    await write([
      operation('class.update_info', {
        name: info.name, alias: info.alias ?? '', teacher_name: info.teacher_name, school_year: info.school_year,
      }, info.rev),
      operation('student.set_exempt_rules', { student_id, rules: roster.students[0].exempt_rules }, roster.students[0].rev),
      operation('group.save', { group_key: 'a', name: groups.groups[0].name }, groups.groups[0].rev),
      operation('announcement.save', {
        announcement_id, text: announcement.text, color: announcement.color, rotation: Number(announcement.rotation),
      }, announcement.rev),
      operation('seating.save', seats, seating.rev),
    ])
    expect((await read('get_students', { limit: 1 })).students).toEqual(roster.students)
    expect((await read('get_groups', { limit: 1 })).groups).toEqual(groups.groups)
    expect((await read('get_seating')).seating).toEqual([seating])
    expect((await read('get_announcements')).announcements).toEqual([announcement])
    expect((await read('get_class_info')).class_info).toMatchObject([{ alias: '', rev: 2 }])
    await write([operation('announcement.remove', { announcement_id }, announcement.rev)])
    expect((await read('get_announcements')).announcements)
      .toMatchObject([{ announcement_id, removed: true, rev: 2 }])
  })

  test('十種版本衝突只回必要現況，批次只保留目標鍵', async () => {
    const f = await fixture()
    const [student_id] = f.studentIds
    const announcement_id = randomUUID()
    const group_key = 'team'
    const classInfo = { name: '合成班名', alias: '合成別名', teacher_name: '合成村長新名', school_year: '115' }
    const rules = [{ keyword: '合成規則關鍵字', taskType: '合成類型' }]
    const group = { group_key, name: '合成小隊名稱', leader_student_id: student_id }
    const announcement = { announcement_id, text: '合成公告正文', color: 'green', rotation: 12.5 }
    const seating = {
      rows: 2, cols: 2, view: 'teacher', seats: { '1_1': student_id },
      objects: {}, custom_objects: [{ name: '合成自訂物件' }],
    }
    const send = args => f.call('submit_operations', args)
    const call_id = randomUUID()
    const note = '合成備註'
    const committed = [
      operation('class.update_info', classInfo, 1),
      operation('student.update_profile', { student_id, name: '測試11', avatar: '合成頭像' }, 1),
      operation('student.set_exempt_rules', { student_id, rules }, 2),
      operation('group.save', group, 0),
      operation('group.assign_students', { items: [{ student_id, group_key, expect: { rev: 3 } }] }),
      operation('announcement.save', announcement, 0),
      operation('seating.save', seating, 0),
    ]
    const result = await send({ call_id, note, ops: committed })
    expect(result.structuredContent.receipts).toEqual(committed.map(({ op_id }) => ({
      op_id, status: 'committed', code: 'OK', class_seq: expect.any(Number), replayed: false,
    })))
    const stale = [
      operation('class.update_info', classInfo, 99), operation('class.set_status', { status: 'archived' }, 99),
      operation('student.update_profile', { student_id, name: '測試12' }, 99),
      operation('student.set_enrollment', { student_id, enrollment_status: 'home_study' }, 99),
      operation('student.set_exempt_rules', { student_id, rules }, 99),
      operation('group.assign_students', { items: [{ student_id, group_key, expect: { rev: 99 } }] }),
      operation('group.save', group, 99), operation('announcement.save', announcement, 99),
      operation('announcement.remove', { announcement_id }, 99), operation('seating.save', seating, 99),
    ]
    const staleResult = await send({ call_id: randomUUID(), note, ops: stale })
    const { receipts } = staleResult.structuredContent
    const version = (rev, opIndex) => ({ rev, last_op_id: committed[opIndex].op_id })
    const student = { student_id, ...version(4, 4), value: { group_key, seat_number: 1, enrollment_status: 'enrolled' } }
    const classState = { class_id: f.classId, ...version(2, 0), value: { status: 'active' } }
    const announcementState = { announcement_id, ...version(1, 5), value: { removed: false } }
    expect(receipts).toEqual([
      classState, classState, student, student, student,
      { items: [{ student_id, ...version(4, 4), value: { group_key } }] },
      { group_key, ...version(1, 3), value: { leader_student_id: student_id } },
      announcementState, announcementState, version(1, 6),
    ].map((current, index) => ({
      op_id: stale[index].op_id, status: 'rejected', code: 'STALE_STATE', class_seq: null, replayed: false, current,
    })))
    const batches = await f.call('get_agent_batches')
    const member = batches.structuredContent.batches.find(batch => batch.batch_id === call_id).members
    expect(member).toMatchObject([
      {}, { student_id }, { student_id }, { group_key }, { student_ids: [student_id] }, { announcement_id }, {},
    ])
    expect(member.every(({ can_undo }) => can_undo === false)).toBe(true)
    const exported = JSON.stringify([result, staleResult, batches])
    for (const marker of ['測試01', '測試11', '測試12', '合成村莊', '合成村長', ...Object.values(classInfo).slice(0, 3),
      note, rules[0].keyword, group.name, announcement.text, seating.custom_objects[0].name, '合成頭像']) {
      expect(exported).not.toContain(marker)
    }
  })

  test('十一種村莊成員可更正，摘要呈現清空與恢復的前後值，單筆撤銷被拒', async () => {
    const f = await fixture()
    const [student_id, second] = f.studentIds
    const announcement_id = randomUUID()
    const group_key = 'team'
    const rules = [{ keyword: '合成免交', taskType: '合成類型' }]
    const objects = { '1_2': '合成物件' }
    const custom_objects = [{ name: '合成自訂物件' }]
    const assignment = (key, rev) => operation('group.assign_students', {
      items: [{ student_id, group_key: key, expect: { rev } }],
    })
    const chart = (seats, objects, custom_objects, rev) =>
      operation('seating.save', { rows: 2, cols: 2, view: 'teacher', seats, objects, custom_objects }, rev)
    const ops = [
      operation('class.update_info', { name: '合成村莊', alias: '合成別名', teacher_name: '合成村長', school_year: '115' }, 1),
      operation('class.update_info', { name: '合成村莊', alias: '', teacher_name: '', school_year: '115' }, 2),
      operation('class.set_status', { status: 'archived' }, 3),
      operation('class.set_status', { status: 'active' }, 4),
      operation('student.add', { student_id: randomUUID(), name: '測試03', seat_number: 3 }),
      operation('student.update_profile', { student_id, avatar: '合成頭像' }, 1),
      operation('student.update_profile', { student_id, avatar: null, name: '測試11', seat_number: 11 }, 2),
      operation('student.set_enrollment', { student_id, enrollment_status: 'home_study' }, 3),
      operation('student.set_exempt_rules', { student_id, rules }, 4),
      operation('student.set_exempt_rules', { student_id, rules: [] }, 5),
      operation('group.save', { group_key, name: '合成小隊', leader_student_id: second }, 0),
      operation('group.save', { group_key, name: '合成新小隊' }, 1),
      assignment(group_key, 6), assignment('unassigned', 7),
      operation('group.save', { group_key, name: '合成新小隊', leader_student_id: null }, 2),
      operation('announcement.save', { announcement_id, text: '合成公告', color: 'green', rotation: 12.5 }, 0),
      operation('announcement.save', { announcement_id, text: '合成公告' }, 1),
      operation('announcement.remove', { announcement_id }, 2),
      operation('announcement.save', { announcement_id, text: '合成公告' }, 3),
      chart({ '1_1': student_id, '2_2': second }, objects, custom_objects, 0),
      chart({ '2_2': second }, {}, [], 1),
    ]
    const callId = randomUUID()
    expect((await f.sql(ops, callId)).receipts.map(({ code }) => code)).toEqual(ops.map(() => 'OK'))
    const { members, seats } = (await queryAgentBatches(f.client, f.classId, new Date().toISOString()))
      .find(batch => batch.batch_id === callId)
    expect(members.map(({ result, can_undo }) => ({ result, can_undo })))
      .toEqual(ops.map(() => ({ result: 'correctable', can_undo: false })))
    const student = { id: student_id, seat: 11, name: '測試11' }
    const secondStudent = { id: second, seat: 2, name: '測試02' }
    const difference = (field, before, after) => ({ field, before, after })
    const created = (field, after) => ({ field, after })
    expect(members[1].changes).toEqual([difference('alias', '合成別名', ''), difference('teacher_name', '合成村長', '')])
    expect(members[2].changes).toEqual([difference('status', 'active', 'archived')])
    expect(members[3].changes).toEqual([difference('status', 'archived', 'active')])
    expect(members[4].changes).toEqual([created('name', '測試03'), created('seat_number', 3), created('group_key', null)])
    expect(members[6].changes).toEqual([
      difference('name', '測試01', '測試11'), difference('seat_number', 1, 11), difference('avatar', '合成頭像', null),
    ])
    expect(members[7].changes).toEqual([difference('enrollment_status', 'enrolled', 'home_study')])
    expect(members[9].changes).toEqual([difference('exempt_rules', rules, [])])
    expect(members.slice(4, 10).every(member => member.student !== null)).toBe(true)
    expect(members[10].changes).toEqual([created('name', '合成小隊'), created('leader', secondStudent)])
    expect(members[11].changes).toEqual([difference('name', '合成小隊', '合成新小隊')])
    const group = { key: group_key, name: '合成新小隊' }
    expect(members[13]).toMatchObject({ students: [student], changes: [
      { ...difference('group', group, null), student },
    ] })
    expect(members[14]).toMatchObject({ group, changes: [difference('leader', secondStudent, null)] })
    expect(members[15].changes).toEqual([
      created('text', '合成公告'), created('color', 'green'), created('rotation', 12.5), created('removed', false),
    ])
    expect(members[16].changes).toEqual([difference('color', 'green', null), difference('rotation', 12.5, null)])
    expect(members[17]).toMatchObject({
      announcement: { id: announcement_id, text: '合成公告' }, changes: [difference('removed', false, true)],
    })
    expect(members[18].changes).toEqual([difference('removed', true, false)])
    expect(members[19].students).toEqual([student, secondStudent])
    expect(members[20]).toMatchObject({ students: [student], changes: [
      { ...difference('seat', '1_1', null), student }, difference('objects', objects, {}),
      difference('custom_objects', custom_objects, []),
    ] })
    expect(seats).toEqual([2, 3, 11])
    const byType = new Map(ops.map(op => [op.type, op]))
    const undos = [...byType.values()].map(op => operation('op.undo', { target_op_id: op.op_id }))
    const undone = await f.sql(undos)
    expect(undone.receipts.map(({ code }) => code)).toEqual(undos.map(() => 'NOT_UNDOABLE'))
    const stored = await f.client.query('SELECT code FROM ppt.operations WHERE op_id = ANY($1)', [undos.map(op => op.op_id)])
    expect(stored.rows).toEqual(undos.map(() => ({ code: 'NOT_UNDOABLE' })))
  })

  test('建班與承接維持關閉，SQL 保存拒絕收據而工具在寫入前拒絕', async () => {
    const f = await fixture()
    const counts = async () => (await f.client.query(`
      SELECT (SELECT count(*) FROM ppt.classes) AS classes,
        (SELECT count(*) FROM ppt.class_ownership) AS ownership,
        (SELECT count(*) FROM ppt.class_authorizations) AS authorizations
    `)).rows
    const before = await counts()
    const ops = [
      operation('class.create', { name: '合成新班', alias: '', teacher_name: '合成村長', school_year: '115' }),
      operation('class.create', { inherit_from_class_id: f.classId }),
    ]
    const stored = () => f.client.query('SELECT code FROM ppt.operations WHERE op_id = ANY($1)', [ops.map(op => op.op_id)])
    for (const op of ops) {
      expect(await f.call('submit_operations', { call_id: randomUUID(), ops: [op] }))
        .toMatchObject({ isError: true, content: [{ text: '工具參數不合法' }] })
    }
    expect((await stored()).rows).toEqual([])
    expect((await f.sql(ops)).receipts).toMatchObject(ops.map(() => ({ code: 'FORBIDDEN_ROLE' })))
    expect((await stored()).rows).toEqual(ops.map(() => ({ code: 'FORBIDDEN_ROLE' })))
    expect(await counts()).toEqual(before)
  })
})
