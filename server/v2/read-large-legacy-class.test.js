import { beforeAll, expect, test } from 'vitest'
import { importConvertedClass } from '../db-v2/import/index.js'
import { convertForImport, importOptions } from '../db-v2/test-support/import-fixtures.js'
import { connectAsRole } from '../db-v2/test-support/roles.js'
import { describeDatabase, useTestDatabase } from '../db-v2/test-support/suite.js'
import { queryLegacyEffects } from './read/legacy-effects.js'
import { largeLegacyClass } from './test-support/large-legacy-class.js'

function transactionScanLoops(node) {
  const loops = node['Relation Name'] === 'transactions' ? [node['Actual Loops']] : []
  return loops.concat((node.Plans ?? []).flatMap(transactionScanLoops))
}

describeDatabase('大班舊版歷史效果', () => {
  const database = useTestDatabase()
  let classId
  let web

  beforeAll(async () => {
    const owner = await connectAsRole(database(), 'ppt_owner')
    const converted = convertForImport(largeLegacyClass())
    const imported = await importConvertedClass(owner, converted, { ...importOptions, classStatus: 'archived' })
    expect(imported).toMatchObject({
      status: 'imported',
      counts: { students: 29, tasks: 310, submissions: 8540, transactions: 2788, effects: 728 },
    })
    classId = imported.class_id
    await owner.query('ANALYZE ppt.transactions, ppt.effects, ppt.tasks')
    web = await connectAsRole(database(), 'ppt_web')
  }, 15000)

  test('整班讀取不為個別效果或根交易重掃交易表', async () => {
    const explainingClient = {
      query(sql, params) {
        return web.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + sql, params)
      },
    }
    const [explained] = await queryLegacyEffects(explainingClient, classId, {})
    const [{ Plan: plan }] = explained['QUERY PLAN']
    expect(plan['Actual Rows']).toBe(728)
    expect(Math.max(...transactionScanLoops(plan)), '單一交易表掃描的最多執行次數').toBe(1)
  }, 30000)
})
