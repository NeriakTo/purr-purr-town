import { beforeAll, expect, it, vi } from 'vitest'
import { runImportCli } from './import/cli.js'
import { importConvertedClass } from './import/index.js'
import { effectMarkers, effectSource } from './test-support/import-effect-fixtures.js'
import { convertForImport, importDecisions, importOptions, importSource } from './test-support/import-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班歷史效果匯入摘要與版本', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  it('預設試匯，摘要只提供效果的計數，遮罩合成姓名、標題及交易理由', async () => {
    const source = effectSource()
    const converted = convertForImport(source)
    expect(converted.rows.students[0].name).toBe(effectMarkers.name)
    expect(converted.rows.tasks[0].title).toBe(effectMarkers.title)
    expect(converted.rows.transactions.map(({ reason }) => reason)).toContain(effectMarkers.reason)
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
    expect(code).toBe(0)
    expect(stderr.write).not.toHaveBeenCalled()
    expect(stdout.write).toHaveBeenCalledTimes(1)
    const output = stdout.write.mock.calls[0][0]
    for (const marker of Object.values(effectMarkers)) expect(output).not.toContain(marker)
    expect(output).not.toContain(converted.rows.legacy_effects[0].transaction_id)
    const summary = JSON.parse(output)
    expect(summary).toMatchObject({
      mode: 'trial', importer_version: 'v2-import-r6', converter_row_counts: { effects: 2 },
      counts: { effects: 2 }, verification: { ok: true, checked: { effects: 2 } },
    })
    expect(summary.converter_row_counts).not.toHaveProperty('legacy_effects')
  })

  it('同班同批的 r4 舊匯入回版本衝突', async () => {
    const converted = convertForImport(importSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    await owner.query('UPDATE ppt.migration_batches SET importer_version = $2 WHERE class_id = $1', [
      result.class_id, 'v2-import-r4',
    ])
    expect(await importConvertedClass(owner, converted, importOptions)).toMatchObject({
      status: 'rejected', counts: {}, errors: [{ code: 'IMPORTER_VERSION_CONFLICT', value: 'v2-import-r4' }],
    })
  })
})
