import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass, verifyImportedClass } from './import/index.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { convertDuty, dutySource, previousDutyDay } from './test-support/import-duty-fixtures.js'
import { importOptions } from './test-support/import-fixtures.js'
import { ruleMarker, ruleSource, settingMarker } from './test-support/import-rule-fixtures.js'
import { schoolworkMarkers, schoolworkSource } from './test-support/import-schoolwork-fixtures.js'
import { shopMarkers, shopSource } from './test-support/import-shop-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

function compositeSource() {
  const source = schoolworkSource()
  const [first, second] = source.data.students
  source.data.logs[0].status[first.id][schoolworkMarkers.task] = 'late'
  const shop = shopSource()
  first.inventory = shop.data.students[0].inventory
  const rules = ruleSource()
  const duty = dutySource(previousDutyDay)
  const [job] = duty.data.settings.jobs
  source.data.settings = {
    ...rules.data.settings,
    ...shop.data.settings,
    jobs: duty.data.settings.jobs,
    jobAssignments: { [job.id]: [second.id, first.id] },
    dailyDuty: { date: previousDutyDay, studentIds: [second.id, first.id], paid: false },
    dutyJobId: job.id,
  }
  return source
}

describeDatabase('同一合成班的第二階段九類驗收', () => {
  const database = useTestDatabase()
  const options = { ...importOptions, mode: 'formal' }
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  it('九類內容均可讀，二十表核對筆數與實寫相同', async () => {
    const converted = convertDuty(compositeSource())
    expect(converted.errors).toEqual([])
    expect(converted.rows.legacy_effects.map(effect => effect.link_state)).toEqual(['unresolved'])
    const result = await importConvertedClass(owner, converted, options)
    expect(result).toMatchObject({
      status: 'imported', counts: {
        tasks: 2, submissions: 4, effects: 1, rules: 4, rule_versions: 4,
        products: 1, inventory_items: 2, jobs: 2, daily_duties: 1, settings_entries: 7, transactions: 0,
      },
    })
    const classId = result.class_id
    const [regular, correction] = converted.rows.tasks
    const [first, second] = converted.rows.students
    const [product] = converted.rows.products
    const [job] = converted.rows.jobs
    const [effect] = converted.rows.legacy_effects

    async function readRows(table) {
      const { rows } = await owner.query(`SELECT to_jsonb(t) AS row FROM ppt.${table} AS t WHERE class_id = $1`, [classId])
      return rows.map(entry => entry.row)
    }

    // 作業與繳交
    expect(await readRows('tasks')).toEqual(expect.arrayContaining([
      expect.objectContaining({ class_id: classId, task_id: regular.id, published_on: '2026-08-01', due_on: '2026-08-03', rev: 1 }),
      expect.objectContaining({
        class_id: classId, task_id: correction.id, task_type: '訂正', published_on: '2026-02-01', due_on: '2026-02-05', rev: 1,
      }),
    ]))
    const submission = (taskId, studentId, status) => ({
      class_id: classId, task_id: taskId, student_id: studentId, status, legacy_status_at_import: status,
      rev: 1, basis_rev: 1, assignment_active: true, last_op_id: null,
    })
    expect(await readRows('submissions')).toEqual(expect.arrayContaining([
      submission(regular.id, first.id, 'late'), submission(correction.id, first.id, 'leave'),
      submission(regular.id, second.id, 'pending'), submission(correction.id, second.id, 'pending'),
    ]))

    // 歷史效果
    expect(await readRows('effects')).toEqual([expect.objectContaining({
      class_id: classId, effect_id: effect.id, student_id: first.id,
      subject_kind: 'task', subject_key: regular.id, status: 'legacy_unresolved', origin: 'legacy',
      event: null, root_transaction_id: null, suggested_transaction_id: null,
    })])

    // 規則及第 1 版
    const rules = await readRows('rules')
    const versions = await readRows('rule_versions')
    const manualId = converted.rows.rules[0].id
    expect(rules).toContainEqual(expect.objectContaining({ class_id: classId, rule_id: manualId, kind: 'manual', event: null, rev: 1 }))
    const events = rules.filter(rule => rule.kind === 'event')
    expect(events.map(rule => rule.event).sort()).toEqual(['daily_quest.complete', 'submission.late', 'submission.missing'])
    const lateId = events.find(rule => rule.event === 'submission.late').rule_id
    expect(versions).toEqual(expect.arrayContaining([
      expect.objectContaining({ class_id: classId, rule_id: manualId, rev: 1, name: ruleMarker, amount: -123 }),
      expect.objectContaining({ class_id: classId, rule_id: lateId, rev: 1, amount: -17 }),
    ]))
    expect(versions.map(({ class_id, rule_id, rev }) => [class_id, rule_id, rev]).sort())
      .toEqual(rules.map(({ class_id, rule_id, rev }) => [class_id, rule_id, rev]).sort())

    // 商品及同商品的兩件背包快照
    expect(await readRows('products')).toEqual([expect.objectContaining({
      class_id: classId, product_id: product.id, price: 2, price_unit: 'fish', stock: 4, initial_stock: 9,
    })])
    const [firstItem, secondItem] = converted.rows.inventory_items
    const inventory = (itemId, name, icon) => expect.objectContaining({
      class_id: classId, item_id: itemId, student_id: first.id, product_id: product.id,
      product_name: name, product_icon: icon, purchase_transaction_id: null,
    })
    expect(await readRows('inventory_items')).toEqual(expect.arrayContaining([
      inventory(firstItem.id, shopMarkers.snapshot, '◇'), inventory(secondItem.id, '', '🎁'),
    ]))

    // 職務、值日與設定
    expect(await readRows('jobs')).toContainEqual(expect.objectContaining({
      class_id: classId, job_id: job.id, origin: 'migration', assignee_ids: [second.id, first.id],
    }))
    expect(await readRows('daily_duties')).toEqual([{
      class_id: classId, duty_date: previousDutyDay, student_ids: [second.id, first.id], rev: 1, last_op_id: null,
    }])
    expect(await readRows('transactions')).toEqual([])
    const setting = (key, value) => ({ class_id: classId, key, value, rev: 1, last_op_id: null })
    expect(await readRows('settings_entries')).toEqual(expect.arrayContaining([
      setting('currency', { base: { name: settingMarker }, tier1: { rate: 12 }, tier2: { rate: 34 } }),
      setting('dutyJobId', job.id),
    ]))

    expect(Object.keys(result.counts)).toHaveLength(20)
    expect(await verifyImportedClass(owner, converted, options)).toEqual({ ok: true, checked: result.counts, mismatches: [] })
  })

  it('前八類已實寫，最後一筆值日職務設定觸發 SQL NOT NULL 後所有表零列', async () => {
    const converted = convertDuty(compositeSource())
    const classId = converted.rows.classes[0].id
    expect(converted.errors).toEqual([])
    const writes = new Map()
    let finalSettingAttempted = false
    const client = {
      async query(sql, args) {
        const table = sql.match(/INSERT INTO ppt\.(\w+)/)?.[1]
        if (table === 'settings_entries' && args[1] === 'dutyJobId') {
          expect(args[0]).toBe(classId)
          expect(args[2]).toBe(JSON.stringify(converted.rows.jobs[0].id))
          expect(Object.fromEntries(writes)).toMatchObject({
            tasks: 2, submissions: 4, effects: 1, rules: 4, rule_versions: 4, settings_entries: 6,
            products: 1, inventory_items: 2, jobs: 2, daily_duties: 1,
          })
          finalSettingAttempted = true
          return owner.query(sql, [args[0], args[1], null, ...args.slice(3)])
        }
        const result = await owner.query(sql, args)
        if (table) writes.set(table, (writes.get(table) ?? 0) + result.rowCount)
        return result
      },
    }
    await expect(importConvertedClass(client, converted, options)).rejects.toMatchObject({
      code: '23502', schema: 'ppt', table: 'settings_entries', column: 'value',
    })
    expect(finalSettingAttempted).toBe(true)
    await expectNoClassRows(owner, classId)
  })
})
