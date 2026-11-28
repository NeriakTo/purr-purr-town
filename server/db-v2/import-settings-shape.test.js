import { expect, it } from 'vitest'
import { mapSettings } from './import/plan-settings.js'
import { convertForImport, importSource } from './test-support/import-fixtures.js'

it.each([
  ['currencyRates', null], ['currencyRates', []], ['currencyRates', 'invalid'],
  ['shop', null], ['shop', []], ['shop', 'invalid'],
])('低層設定對照拒絕非物件 %s %j', (key, raw) => {
  const source = importSource()
  source.data.settings[key] = raw
  const { rows } = convertForImport(source)
  const settings = new Map(rows.settings_entries.map(row => [row.key, row]))
  const errors = []
  const result = mapSettings(rows.classes[0], settings, errors)
  expect(errors).toEqual([{ code: 'INVALID_IMPORTED_SETTING', path: '/data/settings/' + key, value: raw }])
  expect(result.map(row => row.key)).not.toContain(key === 'shop' ? 'shopMeta' : 'currency')
})
