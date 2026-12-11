import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest'
import { addAgentClass } from '../../db-v2/test-support/agent-fixtures.js'
import { teacher } from '../../db-v2/test-support/operations.js'
import { buildV2App } from '../app.js'
import { createTestSession } from '../test-support/fixtures.js'
import { envelope, sendOps } from '../test-support/ops.js'
import { readJson } from '../test-support/read-json.js'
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

  async function fixture(useHttp = false) {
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
    const origin = useHttp ? await app.listen({ host: '127.0.0.1', port: 0 }) : null

    async function call(name, args = {}) {
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
      const payload = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name, arguments: { class_id: target.classId, ...args },
      } }
      const response = origin
        ? await fetch(origin + '/mcp', { method: 'POST', headers, body: JSON.stringify(payload) })
        : await app.inject({ method: 'POST', url: '/mcp', headers, payload })
      expect(response.status ?? response.statusCode).toBe(200)
      return (await response.json()).result
    }

    async function read(name, args) {
      const result = await call(name, args)
      expect(result?.isError, result?.content[0].text).toBeUndefined()
      return result.structuredContent
    }

    async function write(ops, args = {}) {
      return (await read('submit_operations', { call_id: randomUUID(), ops, ...args })).receipts
    }

    async function sql(ops, callId = randomUUID()) {
      const { rows: [{ receipt }] } = await pool.query(
        'SELECT ppt_agent.mcp_submit_operations($1, $2, $3, NULL, $4::jsonb) AS receipt',
        [hashMcpToken(token), target.classId, callId, JSON.stringify(ops)],
      )
      return receipt
    }

    return { ...target, client, pool, token, call, read, write, sql }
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

  test('MCP 拒絕同格座位表並回傳可讀原因', async () => {
    const f = await fixture()
    const [studentId] = f.studentIds
    const op = operation('seating.save', {
      rows: 2, cols: 2, view: 'teacher', seats: { '0_0': studentId },
      objects: { '0_0': 'door' }, custom_objects: [],
    }, 0)
    const response = await f.call('submit_operations', { call_id: randomUUID(), ops: [op] })
    expect(response.structuredContent.receipts).toMatchObject([
      { op_id: op.op_id, status: 'rejected', code: 'INVALID_PAYLOAD' },
    ])
    expect(response.content).toContainEqual({
      type: 'text', text: `操作 ${op.op_id}：同一格不能同時放學生和物件。`,
    })
    expect(await f.read('get_seating')).toEqual({ seating: [], next_cursor: null })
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
      custom_objects: [{ id: 'custom-1', label: '合成物件', icon: '⭐' }, '合成舊物件'],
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
      exempt_rules: rules, exempt_subjects: [], rev: 2, last_op_id: expect.any(String),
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

    const prior = index => Object.fromEntries(members[index].changes.map(({ field, before }) => [field, before]))
    const restoredRules = operation('student.set_exempt_rules', { student_id, rules: prior(9).exempt_rules }, 8)
    const repairs = [
      operation('class.update_info', { name: '合成村莊', school_year: '115', ...prior(1) }, 5),
      restoredRules,
      operation('group.assign_students', { items: [{
        student_id, group_key: prior(13).group.key, expect: { after_op: restoredRules.op_id },
      }] }),
      operation('group.save', { group_key, name: group.name, leader_student_id: prior(14).leader.id }, 3),
      operation('announcement.save', { announcement_id, text: '合成公告', ...prior(16) }, 4),
      chart({ [prior(20).seat]: student_id, '2_2': second }, prior(20).objects, prior(20).custom_objects, 2),
    ]
    expect((await f.write(repairs)).map(({ code }) => code)).toEqual(repairs.map(() => 'OK'))
    expect((await f.read('get_class_info')).class_info).toMatchObject([{ alias: '合成別名', teacher_name: '合成村長' }])
    expect((await f.read('get_students')).students.find(row => row.student_id === student_id))
      .toMatchObject({ group_key, exempt_rules: rules })
    expect((await f.read('get_groups')).groups).toMatchObject([{ leader_student_id: second }])
    expect((await f.read('get_announcements')).announcements).toMatchObject([
      { color: 'green', rotation: '12.5', removed: false },
    ])
    expect((await f.read('get_seating')).seating).toMatchObject([
      { seats: { '1_1': student_id, '2_2': second }, objects, custom_objects },
    ])
  })

  test('建班與承接維持關閉，SQL 保存拒絕收據而工具在寫入前拒絕', async () => {
    const f = await fixture()
    const counts = async () => (await f.client.query(`
      SELECT (SELECT count(*) FROM ppt.classes) AS classes,
        (SELECT count(*) FROM ppt.class_ownership) AS ownership,
        (SELECT count(*) FROM ppt.class_authorizations) AS authorizations
    `)).rows
    const before = await counts()
    const newClass = {
      class_id: randomUUID(), name: '合成新班', alias: '', teacher_name: '合成村長', school_year: '115',
      student_count: 1, student_ids: [randomUUID()],
    }
    const ops = [
      operation('class.create', newClass),
      operation('class.create', { ...newClass, class_id: randomUUID(), inherit_from_class_id: f.classId }),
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

  test('封存期間讀取保留，其他十種操作均留拒絕收據，老師與小野都能解封', async () => {
    const f = await fixture()
    const [student_id] = f.studentIds
    const announcement_id = randomUUID()
    const archiveId = randomUUID()
    const archived = operation('class.set_status', { status: 'archived' }, 1)
    expect(await f.write([archived], { call_id: archiveId })).toMatchObject([{ code: 'OK' }])
    const app = buildV2App({ pool: f.pool })
    onTestFinished(() => app.close())
    const token = await createTestSession(f.client, teacher.id)
    const context = { app, token, target: f }
    expect((await readJson(context, 'classes')).classes).toEqual(expect.arrayContaining([
      expect.objectContaining({ class_id: f.classId, value: expect.objectContaining({ status: 'archived' }) }),
    ]))
    expect((await f.read('get_class_info')).class_info).toMatchObject([{ status: 'archived', rev: 2 }])
    expect((await f.read('get_students')).students).toHaveLength(2)
    expect((await f.read('get_groups')).groups).toEqual([])
    expect((await f.read('get_announcements')).announcements).toEqual([])
    expect((await f.read('get_seating')).seating).toEqual([])
    const ops = [
      operation('class.update_info', { name: '合成新班', alias: '', teacher_name: '', school_year: '115' }, 2),
      operation('student.add', { student_id: randomUUID(), name: '測試03', seat_number: 3 }),
      operation('student.update_profile', { student_id, name: '測試11' }, 1),
      operation('student.set_enrollment', { student_id, enrollment_status: 'home_study' }, 2),
      operation('student.set_exempt_rules', { student_id, rules: [] }, 3),
      operation('group.assign_students', { items: [{ student_id, group_key: 'a', expect: { rev: 3 } }] }),
      operation('group.save', { group_key: 'a', name: '合成小隊' }, 0),
      operation('announcement.save', { announcement_id, text: '合成公告' }, 0),
      operation('announcement.remove', { announcement_id }, 1),
      operation('seating.save', { rows: 2, cols: 2, view: 'teacher', seats: {}, objects: {}, custom_objects: [] }, 0),
    ]
    const denied = await f.write(ops)
    expect(denied).toEqual(ops.map(({ op_id }) => ({
      op_id, status: 'rejected', code: 'CLASS_ARCHIVED', class_seq: null, replayed: false,
    })))
    const stored = await f.client.query('SELECT code FROM ppt.operations WHERE op_id = ANY($1)', [ops.map(op => op.op_id)])
    expect(stored.rows).toEqual(ops.map(() => ({ code: 'CLASS_ARCHIVED' })))
    const batches = (await f.read('get_agent_batches')).batches
    expect(batches.flatMap(batch => batch.members).every(member => member.can_undo === false)).toBe(true)
    expect(batches.find(batch => batch.batch_id === archiveId).members).toMatchObject([
      { op_id: archived.op_id, type: 'class.set_status', status_value: 'archived' },
    ])
    const summary = (await readJson(context, 'state')).agent_batches
    expect(summary.find(batch => batch.batch_id === archiveId).members).toMatchObject([
      { type: 'class.set_status', result: 'correctable', can_undo: false },
    ])
    const restored = await sendOps(context, envelope(f.classId, [{
      class_id: f.classId, ...operation('class.set_status', { status: 'active' }, 2),
    }]))
    expect(restored.statusCode).toBe(200)
    expect(restored.json()).toMatchObject({ receipts: [{ code: 'OK' }] })
    const retries = ops.map((op, index) => ({
      ...op, op_id: randomUUID(), ...(index === 0 && { expect: { rev: 3 } }),
    }))
    expect((await f.write(retries)).map(({ code }) => code)).toEqual(ops.map(() => 'OK'))
    expect((await f.write([
      operation('class.set_status', { status: 'archived' }, 4),
      operation('class.set_status', { status: 'active' }, 5),
    ])).map(({ code }) => code)).toEqual(['OK', 'OK'])
  })

  test('業務拒絕保存收據，跨班寫入維持班級邊界與既有同編號語意', async () => {
    const f = await fixture()
    const foreign = await fixture()
    const [student_id] = f.studentIds
    const foreignId = foreign.studentIds[0]
    const announcement_id = randomUUID()
    expect(await foreign.write([operation('announcement.save', { announcement_id, text: '合成外班公告' }, 0)]))
      .toMatchObject([{ code: 'OK' }])
    const rejected = [
      operation('student.update_profile', { student_id: foreignId, name: '測試11' }, 1),
      operation('student.set_enrollment', { student_id: foreignId, enrollment_status: 'archived' }, 1),
      operation('student.set_exempt_rules', { student_id: foreignId, rules: [] }, 1),
      operation('group.assign_students', { items: [{ student_id: foreignId, group_key: 'a', expect: { rev: 1 } }] }),
      operation('group.save', { group_key: 'a', name: '合成小隊', leader_student_id: foreignId }, 0),
      operation('seating.save', {
        rows: 2, cols: 2, view: 'teacher', seats: { '1_1': foreignId }, objects: {}, custom_objects: [],
      }, 0),
      operation('announcement.remove', { announcement_id }, 1),
      operation('student.add', { student_id: randomUUID(), name: '測試03', seat_number: 1 }),
      operation('student.add', { student_id, name: '測試03', seat_number: 3 }),
    ]
    expect(await f.write(rejected)).toEqual(rejected.map(({ op_id }, index) => ({
      op_id, status: 'rejected', class_seq: null, replayed: false,
      code: index < 7 ? 'NOT_FOUND' : index === 7 ? 'INVALID_PAYLOAD' : 'ID_CONFLICT',
    })))
    const cross = operation('student.update_profile', { student_id: foreignId, name: '測試11' }, 1)
    expect(await f.read('submit_operations', { class_id: foreign.classId, call_id: randomUUID(), ops: [cross] }))
      .toMatchObject({ status: 'retry', code: 'CLASS_FORBIDDEN' })
    const stored = await f.client.query('SELECT op_id FROM ppt.operations WHERE op_id = ANY($1)', [
      [...rejected.map(op => op.op_id), cross.op_id],
    ])
    expect(stored.rows.map(row => row.op_id).sort()).toEqual(rejected.map(op => op.op_id).sort())
    expect((await f.write([
      operation('student.set_enrollment', { student_id, enrollment_status: 'transferred' }, 1),
      operation('student.add', { student_id: foreignId, name: '測試03', seat_number: 1 }),
      operation('student.set_enrollment', { student_id, enrollment_status: 'enrolled' }, 2),
      operation('student.update_profile', { student_id, seat_number: 4 }, 2),
      operation('student.set_enrollment', { student_id, enrollment_status: 'enrolled' }, 3),
      operation('announcement.save', { announcement_id, text: '合成本班公告' }, 0),
    ])).map(({ code }) => code)).toEqual(['OK', 'OK', 'INVALID_TRANSITION', 'OK', 'OK', 'OK'])
    const students = (await foreign.read('get_students')).students
    expect(students.find(student => student.student_id === foreignId)).toMatchObject({
      name: '測試01', enrollment_status: 'enrolled', exempt_rules: [], rev: 1,
    })
    expect((await foreign.read('get_announcements')).announcements).toMatchObject([
      { announcement_id, text: '合成外班公告', removed: false, rev: 1 },
    ])
  })

  test('空正文與越界角度的舊公告保留，SQL 原值寫回拒絕並可改成合法值', async () => {
    const f = await fixture()
    const ids = [randomUUID(), randomUUID()].sort()
    await f.client.query(`
      INSERT INTO ppt.announcements (class_id, announcement_id, text, rotation)
      VALUES ($1, $2, '', 0), ($1, $3, '合成舊公告', 361)
    `, [f.classId, ...ids])
    const first = await f.read('get_announcements', { limit: 1 })
    const second = await f.read('get_announcements', { cursor: first.next_cursor })
    const original = [...first.announcements, ...second.announcements]
    expect(original).toMatchObject([{ text: '', rotation: '0' }, { text: '合成舊公告', rotation: '361' }])
    const originalSaves = original.map(({ announcement_id, text, color, rotation, rev }) =>
      operation('announcement.save', { announcement_id, text, color, rotation: Number(rotation) }, rev))
    expect(await f.call('submit_operations', { call_id: randomUUID(), ops: originalSaves }))
      .toMatchObject({ isError: true, content: [{ text: '工具參數不合法' }] })
    expect((await f.sql(originalSaves)).receipts).toMatchObject(original.map(() => ({ code: 'INVALID_PAYLOAD' })))
    const rejected = await f.client.query('SELECT code FROM ppt.operations WHERE op_id = ANY($1)',
      [originalSaves.map(op => op.op_id)])
    expect(rejected.rows).toEqual(original.map(() => ({ code: 'INVALID_PAYLOAD' })))
    expect((await f.read('get_announcements')).announcements).toEqual(original)
    const legal = originalSaves.map(op => operation('announcement.save', {
      ...op.payload, text: op.payload.text || '合成補正文', rotation: Math.min(360, op.payload.rotation),
    }, 1))
    expect(await f.write(legal)).toMatchObject(legal.map(() => ({ code: 'OK' })))
  })

  test('五支 SQL 讀取各自驗權杖有效期及班級交集', async () => {
    const f = await fixture()
    const classOnly = await addAgentClass(f.client)
    const tokenOnly = await fixture()
    await f.client.query('DELETE FROM ppt.class_authorizations WHERE class_id = $1', [tokenOnly.classId])
    const calls = [
      'mcp_get_roster($1, $2, NULL, NULL, 10)', 'mcp_get_class_info($1, $2)',
      'mcp_get_groups($1, $2, NULL, 10)', 'mcp_get_announcements($1, $2, NULL, 10)', 'mcp_get_seating($1, $2)',
    ]
    const q = (call, hash, id) => f.pool.query('SELECT * FROM ppt_agent.' + call, [hash, id])
    const hash = hashMcpToken(f.token)
    for (const call of calls) {
      await expect(q(call, hash, f.classId)).resolves.toHaveProperty('rows')
      await expect(q(call, '錯誤雜湊', f.classId)).rejects.toMatchObject({ code: '42501' })
      await expect(q(call, hash, classOnly.classId)).rejects.toMatchObject({ code: '42501' })
      await expect(q(call, hashMcpToken(tokenOnly.token), tokenOnly.classId)).rejects.toMatchObject({ code: '42501' })
    }
    await f.client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = created_at WHERE token_hash = $1', [hash])
    for (const call of calls) await expect(q(call, hash, f.classId)).rejects.toMatchObject({ code: '42501' })
    await f.client.query('UPDATE ppt_web_state.mcp_tokens SET expires_at = NULL, revoked_at = now() WHERE token_hash = $1', [hash])
    for (const call of calls) await expect(q(call, hash, f.classId)).rejects.toMatchObject({ code: '42501' })
  })

  test('混合批次撤銷加分，村民與公告略過且可更正，工具回覆保留核准的結果', async () => {
    const f = await fixture()
    const [student_id] = f.studentIds
    const targets = rev => [
      operation('announcement.save', { announcement_id: randomUUID(), text: '合成公告正文' }, 0),
      operation('student.update_profile', { student_id, name: rev === 1 ? '測試11' : '測試12' }, rev),
      operation('points.adjust', { student_id, amount: 5 }),
    ]
    const firstId = randomUUID()
    const first = targets(1)
    await f.sql(first, firstId)
    const undo = (id, opCount = 3) => operation('batch.undo', { batch_id: id, expect_op_count: opCount })
    const { receipts: [{ result }] } = await f.sql([undo(firstId)])
    expect(result.items).toMatchObject([...first].reverse().map(({ op_id }, index) => ({
      target_op_id: op_id, outcome: index === 0 ? 'undone' : 'skipped', ...(index > 0 && { code: 'NOT_UNDOABLE' }),
    })))
    expect(result.items[0]).not.toHaveProperty('code')
    const secondId = randomUUID()
    const second = targets(2)
    await f.write(second, { call_id: secondId, note: '合成備註' })
    const [receipt] = await f.write([undo(secondId)])
    expect(receipt.result.items).toEqual([...second].reverse().map(({ op_id }, index) => ({
      target_op_id: op_id, code: index === 0 ? 'OK' : 'NOT_UNDOABLE',
    })))
    for (const marker of ['合成公告正文', '合成備註', '測試11', '測試12']) {
      expect(JSON.stringify(receipt)).not.toContain(marker)
    }
    const summaries = await queryAgentBatches(f.client, f.classId, new Date().toISOString())
    expect(summaries.find(batch => batch.batch_id === secondId).members.map(member => member.result))
      .toEqual(['correctable', 'correctable', 'undone'])
  })

  test('HTTP 讀取五域，四筆共同修改後從批次找到對象並以原值更正', async () => {
    const f = await fixture(true)
    const [student_id, second] = f.studentIds
    const group_key = 'team'
    const announcement_id = randomUUID()
    const seating = {
      rows: 2, cols: 2, view: 'teacher', seats: { '1_1': student_id, '2_2': second },
      objects: { '1_2': 'obj_1' }, custom_objects: [{ id: 'obj_1', label: '合成物件', icon: '⭐' }],
    }
    const original = [
      operation('class.update_info', {
        name: '合成專屬班名', alias: '合成專屬別名', teacher_name: '合成新村長', school_year: '115',
      }, 1),
      operation('student.set_exempt_rules', { student_id, rules: [{ keyword: '合成免交關鍵字', taskType: '合成類型' }] }, 1),
      operation('group.save', { group_key, name: '合成專屬小隊', leader_student_id: second }, 0),
      operation('announcement.save', { announcement_id, text: '合成原公告', color: 'green', rotation: 12.5 }, 0),
      operation('seating.save', seating, 0),
    ]
    const expectOk = (receipts, length) => expect(receipts.map(({ code }) => code)).toEqual(Array(length).fill('OK'))
    expectOk(await f.write(original), 5)
    const snapshot = async () => ({
      student: (await f.read('get_students')).students.find(student => student.student_id === student_id),
      info: (await f.read('get_class_info')).class_info[0],
      group: (await f.read('get_groups')).groups[0],
      announcement: (await f.read('get_announcements')).announcements[0],
      seating: (await f.read('get_seating')).seating[0],
    })
    const before = await snapshot()
    const scopedMarkers = {
      student: ['測試01', '合成免交關鍵字'],
      info: ['合成專屬班名', '合成專屬別名', '合成新村長'],
      group: ['合成專屬小隊'],
      announcement: ['合成原公告'],
      seating: ['合成物件'],
    }
    const allMarkers = [...Object.values(scopedMarkers).flat(), '合成備註', '合成村長']
    for (const [field, markers] of Object.entries(scopedMarkers)) {
      const exported = JSON.stringify(before[field])
      for (const marker of allMarkers) {
        if (markers.includes(marker)) expect(exported).toContain(marker)
        else expect(exported).not.toContain(marker)
      }
    }
    const note = '合成備註'
    const callId = randomUUID()
    const profile = operation('student.update_profile', { student_id, name: '測試11', seat_number: 11 }, before.student.rev)
    const assign = (key, expect) => operation('group.assign_students', { items: [{ student_id, group_key: key, expect }] })
    const changed = [
      profile, assign(group_key, { after_op: profile.op_id }),
      operation('announcement.save', { announcement_id, text: '合成新公告' }, before.announcement.rev),
      operation('seating.save', { ...seating, seats: { '1_1': second, '2_2': student_id } }, before.seating.rev),
    ]
    const changedReceipts = await f.write(changed, { call_id: callId, note })
    expectOk(changedReceipts, 4)
    const after = await snapshot()
    expect(after).toMatchObject({
      student: { student_id, name: '測試11', seat_number: 11, group_key },
      announcement: { text: '合成新公告', color: null, rotation: null },
      seating: { seats: { '1_1': second, '2_2': student_id } },
    })
    expect(after.info).toEqual(before.info)
    expect(after.group).toEqual(before.group)

    const app = buildV2App({ pool: f.pool })
    onTestFinished(() => app.close())
    const teacherToken = await createTestSession(f.client, teacher.id)
    const summaries = (await readJson({ app, token: teacherToken, target: f }, 'state')).agent_batches
    const card = summaries.find(batch => batch.batch_id === callId)
    expect(card).toMatchObject({ note, seats: [2, 11], members: [
      { changes: [{ field: 'name', before: '測試01', after: '測試11' }, { field: 'seat_number', before: 1, after: 11 }] },
      { changes: [{ field: 'group', before: null, after: { key: group_key, name: before.group.name } }] },
      { changes: [
        { field: 'text', before: '合成原公告', after: '合成新公告' },
        { field: 'color', before: 'green', after: null }, { field: 'rotation', before: 12.5, after: null },
      ] },
      { changes: [
        { field: 'seat', before: '1_1', after: '2_2' }, { field: 'seat', before: '2_2', after: '1_1' },
      ] },
    ] })
    const batchRead = await f.read('get_agent_batches')
    const priorEdit = batchRead.batches.find(batch => batch.batch_id === callId).members
      .find(member => member.type === 'student.update_profile')
    expect(priorEdit.student_id).toBe(student_id)
    const nameAndSeat = operation('student.update_profile', {
      student_id: priorEdit.student_id, name: before.student.name, seat_number: before.student.seat_number,
    }, after.student.rev)
    const { rotation, color, text } = before.announcement
    expectOk(await f.write([
      nameAndSeat, assign(before.student.group_key ?? 'unassigned', { after_op: nameAndSeat.op_id }),
      operation('announcement.save', { announcement_id, text, color, rotation: Number(rotation) }, after.announcement.rev),
      operation('seating.save', seating, after.seating.rev),
    ]), 4)
    const versionless = input => Object.fromEntries(Object.entries(input).map(([key, row]) => [
      key, Object.fromEntries(Object.entries(row).filter(([field]) => field !== 'rev' && field !== 'last_op_id')),
    ]))
    const restored = await snapshot()
    expect(versionless(restored)).toEqual(versionless(before))
    const markers = [...allMarkers, '測試11', '合成新公告']
    for (const marker of markers) expect(JSON.stringify([changedReceipts, batchRead])).not.toContain(marker)
    expectOk(await f.write([
      operation('class.set_status', { status: 'archived' }, restored.info.rev),
      operation('class.set_status', { status: 'active' }, restored.info.rev + 1),
    ]), 2)
  })
})
