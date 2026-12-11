import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { definitions } from '../../src/revamp/ops/index.js'
import { InvalidOperationInput } from '../../src/revamp/ops/validation.js'
import { addClass, submit } from './test-support/operations.js'
import { operation } from './test-support/schoolwork.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const fiftySubjects = Array.from({ length: 50 }, (_, index) => '合成科目' + (index + 1))
const longSubject = '科'.repeat(51)
const invalidValues = [
  ['51 項', [...fiftySubjects, '合成科目51']],
  ['51 字', [longSubject]],
  ['只有半形空白', ['   ']],
  ['只有全形空白', ['\u3000']],
  ['只有不換行空白', ['\u00A0']],
  ['只有零寬不換行空白', ['\uFEFF']],
  ['只有 Tab 與換行', ['\t\n']],
  ['非陣列', { subject: '合成科目' }],
]
const validValues = [fiftySubjects, ['科'.repeat(50)], ['科'], [' 合成科目 ']]
const taskTypes = [...fiftySubjects, longSubject]
const setting = definitions.find(({ type }) => type === 'setting.set')
const setSetting = (classId, key, value, rev = 0) => operation(classId, 'setting.set', { key, value }, { rev })
const rejectedReceipt = op => ({
  op_id: op.op_id, status: 'rejected', code: 'INVALID_PAYLOAD', replayed: false,
  class_seq: null, committed_at: null,
  result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
  changes: [], warnings: [],
})

async function settingRows(client, classId, key = 'subjects') {
  const { rows } = await client.query(
    'SELECT value, rev, last_op_id FROM ppt.settings_entries WHERE class_id = $1 AND key = $2',
    [classId, key],
  )
  return rows
}

async function expectSavedSetting(client, op) {
  const { class_id, op_id, payload: { key, value } } = op
  expect(await submit(client, op)).toEqual({
    op_id, status: 'committed', code: 'OK', replayed: false,
    class_seq: 1, committed_at: expect.any(String),
    result: { noop: false, transactions: [], effects_added: [], effects_reversed: [] },
    changes: [{
      entity: 'setting', key: { key }, prev_rev: 0, rev: 1, last_op_id: op_id,
      prev_value: null, value: { value },
    }],
    warnings: [],
  })
  expect(await settingRows(client, class_id, key)).toEqual([{ value, rev: 1, last_op_id: op_id }])
}

async function subjectFunctions(client) {
  const { rows } = await client.query(`
    SELECT pg_get_functiondef(p.oid) AS definition, p.proacl
    FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('ppt', 'ppt_agent')
    ORDER BY n.nspname, p.proname, p.proargtypes
  `)
  return rows
}

async function replaySubjectSql(client, sql) {
  await client.query('SET ROLE ppt_owner')
  try {
    await client.query(sql)
  } finally {
    await client.query('RESET ROLE')
  }
}

async function classSubjectData(client, classId) {
  const { rows } = await client.query(`
    SELECT
      (SELECT to_jsonb(s) FROM ppt.settings_entries AS s WHERE class_id = $1 AND key = 'subjects') AS setting,
      (SELECT to_jsonb(s) FROM ppt.students AS s WHERE class_id = $1) AS student,
      (SELECT to_jsonb(t) FROM ppt.tasks AS t WHERE class_id = $1) AS task
  `, [classId])
  return rows
}

test.each(invalidValues)('操作層拒絕科目清單：%s', (_, value) => {
  expect(() => setting.prepare({ key: 'subjects', value })).toThrow(InvalidOperationInput)
})

test('操作層對超過 50 項的科目顯示專用訊息', () => {
  expect(() => setting.prepare({ key: 'subjects', value: invalidValues[0][1] })).toThrow('科目最多 50 個')
})

test('操作層接受 50 項、50 字、1 字及前後有空白的科目', () => {
  for (const value of validValues) {
    expect(setting.prepare({ key: 'subjects', value })).toEqual({
      payload: { key: 'subjects', value }, expect: 'auto',
    })
  }
})

test('操作層接受 51 項且含 51 字的任務類型', () => {
  expect(setting.prepare({ key: 'taskTypes', value: taskTypes })).toEqual({
    payload: { key: 'taskTypes', value: taskTypes }, expect: 'auto',
  })
})

test('資料庫設定值表記載科目清單的三項限制', async () => {
  const contents = await readFile(new URL('./README.md', import.meta.url), 'utf8')
  expect(contents).toContain('| `taskTypes` | 不重複的非空字串陣列。 |\n' +
    '| `subjects` | 1 至 50 項不重複的字串陣列，每項 1 至 50 字，不能整項只有空白。 |')
})

test('小野設定文件在預設科目之後記載科目清單限制', async () => {
  const contents = await readFile(new URL('../v2/mcp/README.md', import.meta.url), 'utf8')
  expect(contents.split('\n').find(line => line.startsWith('- `setting.set` 帶'))).toContain(
    '科目清單沒設定時是國語、數學、英語、社會、自然。科目清單最多 50 項，每項 1～50 字且不重複，不能只有空白。',
  )
})

test('操作規格的 OP-43 可用鍵含 subjects，操作表維持 56 列及每列 9 欄', async () => {
  const contract = new URL('../../docs/revamp/operation-contract/02-操作規格-v0.4-操作與點數.md', import.meta.url)
  const contents = await readFile(contract, 'utf8')
  const rows = contents.split('\n').filter(line => /^\| OP-\d{2} \| `/.test(line))
  expect(rows).toHaveLength(56)
  const columns = rows.map(row => row.split('|').slice(1, -1).map(cell => cell.trim()))
  for (const row of columns) expect(row).toHaveLength(9)
  const [, , , , , description] = columns.find(([id]) => id === 'OP-43')
  expect(description.split('可用的鍵固定為：')[1].split('、')).toContain('`subjects`')
})

describeDatabase('班級科目清單限制', () => {
  const database = useTestDatabase()

  test.each(invalidValues)('老師送出%s，留拒絕收據且設定版本不變', async (_, value) => {
    const { client } = database()
    const { classId } = await addClass(client, { students: [] })
    const initial = setSetting(classId, 'subjects', ['合成科目'])
    await expectSavedSetting(client, initial)
    const op = setSetting(classId, 'subjects', value, 1)
    const receipt = rejectedReceipt(op)
    expect(await submit(client, op)).toEqual(receipt)
    const { rows } = await client.query('SELECT receipt FROM ppt.operations WHERE op_id = $1', [op.op_id])
    expect(rows).toEqual([{ receipt }])
    expect(await settingRows(client, classId)).toEqual([{
      value: initial.payload.value, rev: 1, last_op_id: initial.op_id,
    }])
  })

  test('老師可儲存 50 項、50 字、1 字及前後有空白的科目', async () => {
    const { client } = database()
    for (const value of validValues) {
      const { classId } = await addClass(client, { students: [] })
      await expectSavedSetting(client, setSetting(classId, 'subjects', value))
    }
  })

  test('老師可儲存 51 項且含 51 字的任務類型', async () => {
    const { client } = database()
    const { classId } = await addClass(client, { students: [] })
    await expectSavedSetting(client, setSetting(classId, 'taskTypes', taskTypes))
  })

  test('舊版重套新版後函式與權限等同全新安裝，保留資料並拒絕新的 51 字科目', async () => {
    const { client } = database()
    const installed = await subjectFunctions(client)
    const migration = '999-zi-subject-exemptions.sql'
    const oldSql = execFileSync('git', ['show', '627e522:server/db-v2/sql/' + migration], {
      cwd: new URL('../../', import.meta.url), encoding: 'utf8',
    })
    await replaySubjectSql(client, oldSql)

    const { classId } = await addClass(client)
    const existing = setSetting(classId, 'subjects', [longSubject, '合成科目'])
    await expectSavedSetting(client, existing)
    await client.query("UPDATE ppt.students SET name = '測試01', exempt_subjects = $2 WHERE class_id = $1",
      [classId, JSON.stringify(['合成科目'])])
    await client.query(`
      INSERT INTO ppt.tasks (class_id, task_id, title, task_type, published_on, due_on, semester, subject)
      VALUES ($1, '合成作業編號', '合成作業', '合成任務類型', '2026-11-21', '2026-11-22', '115-1', '合成科目')
    `, [classId])
    const beforeReplay = await classSubjectData(client, classId)

    const newSql = await readFile(new URL('./sql/' + migration, import.meta.url), 'utf8')
    await replaySubjectSql(client, newSql)
    expect(await subjectFunctions(client)).toEqual(installed)
    expect(await classSubjectData(client, classId)).toEqual(beforeReplay)

    const op = setSetting(classId, 'subjects', [longSubject], 1)
    expect(await submit(client, op)).toEqual(rejectedReceipt(op))
    expect(await classSubjectData(client, classId)).toEqual(beforeReplay)
  })
})
