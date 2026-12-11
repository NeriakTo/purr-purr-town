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
})
