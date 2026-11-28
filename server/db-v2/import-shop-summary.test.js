import { beforeAll, expect, it, vi } from 'vitest'
import { runImportCli } from './import/cli.js'
import { importConvertedClass } from './import/index.js'
import { convertForImport, importDecisions, importOptions } from './test-support/import-fixtures.js'
import { shopMarkers, shopSource } from './test-support/import-shop-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班商品與背包的 CLI 摘要及版本', () => {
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
    for (const marker of Object.values(shopMarkers)) expect(output).not.toContain(marker)
    return { code, summary: JSON.parse(output) }
  }

  it('CLI 回 r8 與來源、實寫、核對兩表計數並遮罩文字', async () => {
    const source = shopSource()
    const { code, summary } = await run(source)
    const counts = { products: 1, inventory_items: 2 }
    expect(code).toBe(0)
    expect(summary).toMatchObject({
      status: 'imported', importer_version: 'v2-import-r8',
      converter_row_counts: counts, counts, verification: { ok: true, checked: counts },
    })
  })

  it('CLI 拒絕非法商品時只回錯誤碼、路徑與計數', async () => {
    const source = shopSource()
    source.data.settings.shop.products[0].price = shopMarkers.description
    const { code, summary } = await run(source)
    expect(code).toBe(1)
    expect(summary).toMatchObject({
      status: 'rejected', counts: {}, verification: null,
      error_counts: { INVALID_IMPORTED_PRODUCT: 1 }, error_paths: ['/data/settings/shop/products/0/price'],
    })
  })

  it('同班同批已用 r6 匯入時拒絕重跑', async () => {
    const converted = convertForImport(shopSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    await owner.query("UPDATE ppt.migration_batches SET importer_version = 'v2-import-r6' WHERE class_id = $1", [result.class_id])
    expect(await importConvertedClass(owner, converted, importOptions)).toMatchObject({
      status: 'rejected', counts: {}, errors: [{ code: 'IMPORTER_VERSION_CONFLICT', value: 'v2-import-r6' }],
    })
  })
})
