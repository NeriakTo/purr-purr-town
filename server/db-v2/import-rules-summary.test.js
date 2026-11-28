import { beforeAll, expect, it, vi } from 'vitest'
import { runImportCli } from './import/cli.js'
import { importConvertedClass } from './import/index.js'
import { convertForImport, importDecisions, importOptions, importSource } from './test-support/import-fixtures.js'
import { ruleMarker, ruleSource, settingMarker } from './test-support/import-rule-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班規則與設定的匯入摘要及版本', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function run(source) {
    const stdout = { write: vi.fn() }
    const stderr = { write: vi.fn() }
    const code = await runImportCli([
      '<虛構來源檔>', '--database', database().name, '--teacher-id', importOptions.teacherId,
      '--class-status', importOptions.classStatus, '--decisions', JSON.stringify(importDecisions),
    ], {
      readSource: async () => source,
      openConnection: async () => ({ client: await database().connect(), close() {} }),
      stdout, stderr,
    })
    expect(stderr.write).not.toHaveBeenCalled()
    expect(stdout.write).toHaveBeenCalledTimes(1)
    const output = stdout.write.mock.calls[0][0]
    for (const marker of [ruleMarker, settingMarker]) expect(output).not.toContain(marker)
    return { code, summary: JSON.parse(output) }
  }

  it('CLI 白名單回 r8 與三表計數，規則名稱及設定內容皆遮罩', async () => {
    const source = ruleSource()
    const converted = convertForImport(source)
    expect(converted.errors).toEqual([])
    expect(converted.rows.rules[0].raw.label).toBe(ruleMarker)
    expect(converted.rows.settings_entries.find(row => row.key === 'currency').raw.base.name).toBe(settingMarker)
    const { code, summary } = await run(source)
    const counts = { rules: 4, rule_versions: 4, settings_entries: 6 }
    expect(code).toBe(0)
    expect(summary).toMatchObject({
      status: 'imported', importer_version: 'v2-import-r8',
      converter_row_counts: { rules: 1, settings_entries: 10 },
      counts, verification: { ok: true, checked: counts },
    })
    expect(summary.converter_row_counts).not.toHaveProperty('rule_versions')
  })

  it('CLI 拒絕不合法設定時仍遮罩來源內容', async () => {
    const source = ruleSource()
    source.data.settings.shop.icon = { label: settingMarker }
    const { code, summary } = await run(source)
    expect(code).toBe(1)
    expect(summary).toMatchObject({
      status: 'rejected', counts: {}, verification: null,
      error_counts: { INVALID_IMPORTED_SETTING: 1 }, error_paths: ['/data/settings/shop'],
    })
  })

  it('同班同批已用 r5 匯入時拒絕重跑', async () => {
    const converted = convertForImport(importSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    await owner.query('UPDATE ppt.migration_batches SET importer_version = $2 WHERE class_id = $1', [
      result.class_id, 'v2-import-r5',
    ])
    expect(await importConvertedClass(owner, converted, importOptions)).toMatchObject({
      status: 'rejected', counts: {}, errors: [{ code: 'IMPORTER_VERSION_CONFLICT', value: 'v2-import-r5' }],
    })
  })
})
