import { expect, test } from 'vitest'
import { projectors, definitions } from '../../src/revamp/ops/index.js'
import { queryStudentRows } from '../v2/read/classroom-rows.js'
import { addClass, submit } from './test-support/operations.js'
import { operation } from './test-support/schoolwork.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const setting = definitions.find(({ type }) => type === 'setting.set')
const subjects = ['國語', '數學']
const invalidValues = [[], ['國語', '國語'], [1], ['']]

test('操作層接受有效科目清單並拒絕四種無效清單', () => {
  expect(setting.prepare({ key: 'subjects', value: subjects })).toEqual({
    payload: { key: 'subjects', value: subjects }, expect: 'auto',
  })
  for (const value of invalidValues) {
    expect(() => setting.prepare({ key: 'subjects', value })).toThrow('科目須為不重複的非空文字')
  }
})

test('建班預估的新學生有空的不用交科目，設定仍沿用預設', () => {
  const rows = projectors['class.create']({
    payload: { class_id: '合成班級', student_ids: ['測試01'], name: '合成班級' },
  }, () => undefined)
  expect(rows.filter(({ entity }) => entity === 'student' || entity === 'setting')).toEqual([{
    entity: 'student', key: { student_id: '測試01' },
    value: {
      name: '1號村民', seat_number: 1, group_key: null, enrollment_status: 'enrolled',
      avatar: null, exempt_rules: [], exempt_subjects: [],
    },
  }])
})

describeDatabase('科目資料與設定', () => {
  const database = useTestDatabase()

  test('新欄位預設值與學生版本讀取一致', async () => {
    const { client } = database()
    const { classId, studentId } = await addClass(client)
    await client.query("UPDATE ppt.students SET name = '測試01' WHERE class_id = $1", [classId])
    expect(await queryStudentRows(client, classId)).toEqual([{
      entity: 'student', key: { student_id: studentId }, rev: 1,
      value: {
        name: '測試01', seat_number: 1, avatar: null, group_key: null,
        enrollment_status: 'enrolled', exempt_rules: [], exempt_subjects: [],
      },
    }])
    const { rows } = await client.query(`
      SELECT table_name, column_name, is_nullable, column_default
      FROM information_schema.columns WHERE table_schema = 'ppt'
        AND (table_name, column_name) IN (('students', 'exempt_subjects'), ('tasks', 'subject'))
      ORDER BY table_name
    `)
    expect(rows).toEqual([
      { table_name: 'students', column_name: 'exempt_subjects', is_nullable: 'NO', column_default: "'[]'::jsonb" },
      { table_name: 'tasks', column_name: 'subject', is_nullable: 'YES', column_default: null },
    ])
  })

  test('老師設定科目清單，無效清單留拒絕收據', async () => {
    const { client } = database()
    const { classId } = await addClass(client, { students: [] })
    const setSubjects = (value, rev) => operation(classId, 'setting.set', { key: 'subjects', value }, { rev })
    const accepted = await submit(client, setSubjects(subjects, 0))
    expect([accepted.status, accepted.code, accepted.changes]).toEqual(['committed', 'OK', [{
      entity: 'setting', key: { key: 'subjects' }, prev_rev: 0, rev: 1, last_op_id: accepted.op_id,
      prev_value: null, value: { value: subjects },
    }]])
    for (const value of invalidValues) {
      const op = setSubjects(value, 1)
      const receipt = await submit(client, op)
      expect([receipt.status, receipt.code, receipt.changes]).toEqual(['rejected', 'INVALID_PAYLOAD', []])
      const { rows } = await client.query('SELECT receipt FROM ppt.operations WHERE op_id = $1', [op.op_id])
      expect(rows).toEqual([{ receipt }])
    }
  })
})
