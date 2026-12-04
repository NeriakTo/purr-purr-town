import { beforeAll, expect, test } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { addImportedDeduction, addImportedEffect, addImportedSubmission, addImportedTask } from './test-support/legacy-effects.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { queryLegacyEffects } from '../v2/read/legacy-effects.js'
import { largeLegacyClass } from './test-support/large-legacy-class.js'

function transactionScanLoops(node) {
  const loops = node['Relation Name'] === 'transactions' ? [node['Actual Loops']] : []
  return loops.concat((node.Plans ?? []).flatMap(transactionScanLoops))
}

describeDatabase('大班舊版歷史效果', () => {
  const database = useTestDatabase()
  let classId
  let rows
  let web

  beforeAll(async () => {
    const owner = await connectAsRole(database(), 'ppt_owner')
    const converted = convertForImport(largeLegacyClass())
    rows = converted.rows
    const imported = await importConvertedClass(owner, converted, { ...importOptions, classStatus: 'archived' })
    expect(imported).toMatchObject({
      status: 'imported',
      counts: { students: 29, tasks: 310, submissions: 8540, transactions: 2789, effects: 728 },
    })
    classId = imported.class_id
    // 舊版匯入只產生更正與未裁決效果，匯入後再補新版的沖回與連結狀態。
    const reversed = rows.transactions.find(row => row.legacy_id === '假交易-0-1')
    const linked = rows.transactions.find(row => row.legacy_id === '假交易-0-2')
    const target = { classId, studentId: linked.student_id, taskId: await addImportedTask(owner, classId) }
    await addImportedDeduction(owner, target, { kind: 'reversal', root: reversed.id, amount: 10 })
    await addImportedSubmission(owner, target, 'late')
    await addImportedEffect(owner, target, { status: 'active', event: 'submission.late', root: linked.id })
    await owner.query('ANALYZE ppt.transactions, ppt.effects, ppt.tasks')
    web = await connectAsRole(database(), 'ppt_web')
  }, 15000)

  test('整班讀取不為個別效果或根交易重掃交易表', async () => {
    const explainingClient = {
      query(sql, params) {
        return web.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + sql, params)
      },
    }
    await web.query('BEGIN')
    try {
      await web.query('SET LOCAL max_parallel_workers_per_gather = 0')
      const [explained] = await queryLegacyEffects(explainingClient, classId, {})
      const [{ Plan: plan }] = explained['QUERY PLAN']
      const loops = transactionScanLoops(plan)
      expect(plan['Actual Rows']).toBe(728)
      expect(loops.length, '計畫中的交易表掃描節點數').toBeGreaterThan(0)
      expect(Math.max(...loops), '單一交易表掃描的最多執行次數').toBe(1)
    } finally {
      await web.query('ROLLBACK')
    }
  }, 30000)

  test('整班回傳依日期排序的候選金額，排除沖回與已連結交易並保留空候選', async () => {
    const effects = await queryLegacyEffects(web, classId, {})
    const task = rows.tasks.find(row => row.legacy_id === '假作業-0')
    const [student, emptyStudent] = ['假學生-0', '假學生-1'].map(id => rows.students.find(row => row.legacy_id === id))
    const effect = effects.find(row => row.task_id === task.id && row.student_id === student.id)
    const empty = effects.find(row => row.task_id === task.id && row.student_id === emptyStudent.id)
    const transactionIds = new Map(rows.transactions.map(row => [row.legacy_id, row.id]))
    const expected = [0, ...Array.from({ length: 36 }, (_, index) => index + 3)].map(index => ({
      transaction_id: transactionIds.get(`假交易-0-${index}`), effective_amount: index === 0 ? -6 : -10,
    }))
    expect(effect?.candidates).toHaveLength(37)
    expect(effect.candidates.map(({ transaction_id, effective_amount }) => ({ transaction_id, effective_amount }))).toEqual(expected)
    expect(empty?.candidates).toEqual([])
  })
})
