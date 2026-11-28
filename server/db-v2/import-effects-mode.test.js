import { beforeAll, expect, it, vi } from 'vitest'
import { runImportCli } from './import/cli.js'
import { importConvertedClass } from './import/index.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { effectSource } from './test-support/import-effect-fixtures.js'
import { convertForImport, importDecisions, importOptions } from './test-support/import-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

function cliArgs(database, mode) {
  return [
    '<虛構來源檔>', '--database', database, '--teacher-id', importOptions.teacherId,
    '--class-status', importOptions.classStatus, '--decisions', JSON.stringify(importDecisions), '--mode', mode,
  ]
}

it('程式入口拒絕無效模式，且不查資料庫', async () => {
  const client = { query: vi.fn() }
  const converted = convertForImport(effectSource())
  const result = await importConvertedClass(client, converted, { ...importOptions, mode: 'fixture-invalid-mode' })
  expect(result).toMatchObject({
    status: 'rejected', counts: {}, errors: [{ code: 'INVALID_IMPORT_MODE', path: '/options/mode' }],
  })
  expect(client.query).not.toHaveBeenCalled()
})

it('命令列拒絕無效模式，且不讀來源或開連線', async () => {
  const readSource = vi.fn()
  const openConnection = vi.fn()
  const stdout = { write: vi.fn() }
  const stderr = { write: vi.fn() }
  expect(await runImportCli(cliArgs('fixture', 'fixture-invalid-mode'), {
    readSource, openConnection, stdout, stderr,
  })).toBe(2)
  expect(stderr.write.mock.calls).toEqual([['IMPORT_ARGUMENTS_INVALID\n']])
  expect(stdout.write).not.toHaveBeenCalled()
  expect(readSource).not.toHaveBeenCalled()
  expect(openConnection).not.toHaveBeenCalled()
})

describeDatabase('舊班歷史效果匯入模式', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  it('正式模式遇候選就拒絕，所有表該班零列', async () => {
    const converted = convertForImport(effectSource())
    const [candidate] = converted.rows.legacy_effects
    expect(candidate.link_state).toBe('candidate')
    const result = await importConvertedClass(owner, converted, { ...importOptions, mode: 'formal' })
    expect(result).toMatchObject({
      status: 'rejected', counts: {},
      errors: [{ code: 'UNRULED_EFFECT_CANDIDATE', path: candidate.source_path }],
    })
    await expectNoClassRows(owner, converted.rows.classes[0].id)
  })

  it('命令列會傳遞正式模式並回報模式與候選錯誤', async () => {
    const source = effectSource()
    const stdout = { write: vi.fn() }
    const stderr = { write: vi.fn() }
    const code = await runImportCli(cliArgs(database().name, 'formal'), {
      readSource: async () => source,
      openConnection: async () => ({ client: await database().connect(), close() {} }),
      stdout, stderr,
    })
    expect(code).toBe(1)
    expect(stderr.write).not.toHaveBeenCalled()
    expect(stdout.write).toHaveBeenCalledTimes(1)
    expect(JSON.parse(stdout.write.mock.calls[0][0])).toMatchObject({
      mode: 'formal', status: 'rejected', error_counts: { UNRULED_EFFECT_CANDIDATE: 1 }, verification: null,
    })
    await expectNoClassRows(owner, convertForImport(source).rows.classes[0].id)
  })
})
