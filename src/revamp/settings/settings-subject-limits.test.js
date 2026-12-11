import { expect, test } from 'vitest'
import { settingsSnapshot } from './settings-data.js'
import { draftOperations } from './settings-write.js'

const base = settingsSnapshot([]).byAddress.get('subjects')
const fiftySubjects = Array.from({ length: 50 }, (_, index) => '合成科目' + (index + 1))
const build = value => draftOperations(new Map([['subjects', { base, value }]]), '合成班級')

test('一般設定存檔拒絕第 51 個科目且不產生操作', () => {
  expect(build([...fiftySubjects, '合成科目51'])).toEqual({ problem: '科目最多 50 個' })
})

test('一般設定存檔接受 50 項，空清單仍顯示原訊息', () => {
  expect(build(fiftySubjects)).toEqual({
    items: [{ type: 'setting.set', input: { key: 'subjects', value: fiftySubjects } }],
    touched: new Map([['subjects', { base, value: fiftySubjects }]]),
  })
  expect(build([])).toEqual({ problem: '至少保留一個科目' })
})
