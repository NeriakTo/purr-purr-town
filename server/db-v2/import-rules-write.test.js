import { beforeAll, expect, it, vi } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { commitClass } from './test-support/class-create.js'
import { expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importOptions, importSource } from './test-support/import-fixtures.js'
import { ruleMarker, ruleSource } from './test-support/import-rule-fixtures.js'
import { submit } from './test-support/operations.js'
import { connectAsRole } from './test-support/roles.js'
import { retireRule, saveRule } from './test-support/schoolwork.js'
import { setStatus } from './test-support/submissions.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const ruleDetails = `
  SELECT r.kind, r.event, v.name, v.amount, v.icon, v.category
  FROM ppt.rules r JOIN ppt.rule_versions v USING (class_id, rule_id, rev)
  WHERE r.class_id = $1 ORDER BY r.kind, r.event, v.name, v.amount
`

describeDatabase('舊班規則與一般設定寫入', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  it('直接批寫三表，預設內容與建班相同，六個規則編號等於 SQL 算法', async () => {
    const converted = convertForImport(importSource())
    const { class_id: classId } = converted.rows.classes[0]
    const writes = []
    const client = {
      query(sql, args) {
        const table = sql.match(/INSERT INTO ppt\.(\w+)/)?.[1]
        if (table) writes.push(table)
        return owner.query(sql, args)
      },
    }
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result).toMatchObject({ status: 'imported', counts: { rules: 6, rule_versions: 6, settings_entries: 5 } })
    expect(writes.slice(-5)).toEqual(['rules', 'rule_versions', 'settings_entries', 'products', 'jobs'])
    const fresh = await commitClass(owner)
    expect((await owner.query(ruleDetails, [classId])).rows).toEqual((await owner.query(ruleDetails, [fresh.classId])).rows)

    const { rows: ids } = await owner.query(`
      SELECT ppt.class_default_id($1, 'rule', code) AS rule_id
      FROM unnest($2::text[]) AS item(code) ORDER BY rule_id
    `, [classId, ['rule_missing_hw', 'rule_good_speak', 'rule_attendance', 'submission.late', 'submission.missing', 'daily_quest.complete']])
    const { rows: actual } = await owner.query('SELECT rule_id FROM ppt.rules WHERE class_id = $1 ORDER BY rule_id', [classId])
    expect(actual).toEqual(ids)

    const { rows: defaults } = await owner.query('SELECT key, value FROM ppt.class_default_settings() ORDER BY key')
    const { rows: settings } = await owner.query(`
      SELECT key, value, rev, last_op_id FROM ppt.settings_entries WHERE class_id = $1 ORDER BY key
    `, [classId])
    const expected = [...defaults, { key: 'currentSemester', value: '115-1' }].sort((a, b) => a.key.localeCompare(b.key))
    expect(settings).toEqual(expected.map(row => ({ ...row, rev: 1, last_op_id: null })))
  })

  it('新版學期格式不符時整班拒絕，所有表該班零列', async () => {
    const source = importSource()
    source.data.settings.currentSemester = '1155-1'
    const converted = convertForImport(source)
    expect(converted.errors).toEqual([])
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result).toMatchObject({ status: 'rejected', counts: {}, errors: [{ code: 'INVALID_IMPORTED_SEMESTER' }] })
    await expectNoClassRows(owner, result.class_id)
  })

  it('轉換決定未提供切換日時，匯入在查詢前拒絕，所有表該班零列', async () => {
    const converted = convertForImport(ruleSource(), { semesterRule: 'month' })
    expect(converted.errors).toEqual([])
    const { id: classId } = converted.rows.classes[0]
    const client = { query: vi.fn((sql, args) => owner.query(sql, args)) }
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result).toMatchObject({ status: 'rejected', class_id: classId, counts: {} })
    expect(result.errors).toContainEqual({
      code: 'MISSING_RULE_EFFECTIVE_DATE', path: '/decisions/cutoverDate', value: null,
    })
    expect(client.query).not.toHaveBeenCalled()
    await expectNoClassRows(owner, classId)
  })

  it.each([
    ['少第 1 版', 'rule_versions', null, 'WRITTEN_RULE_VERSIONS_MISMATCH'],
    ['同事件多列', 'rules', `INSERT INTO ppt.rules (class_id, rule_id, kind, event, disabled)
      VALUES ($1,'fixture-duplicate','event','submission.late',true)`, 'WRITTEN_RULE_EVENTS_MISMATCH'],
  ])('提交前發現%s就整班退回', async (_label, table, injectedSql, code) => {
    const converted = convertForImport(importSource())
    const { id: classId } = converted.rows.classes[0]
    const client = {
      async query(sql, args) {
        if (sql.includes(`INSERT INTO ppt.${table} (`) && !injectedSql) return { rowCount: 0 }
        const result = await owner.query(sql, args)
        if (sql.includes(`INSERT INTO ppt.${table} (`) && injectedSql) await owner.query(injectedSql, [classId])
        return result
      },
    }
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result).toMatchObject({ status: 'rejected', counts: {}, errors: expect.arrayContaining([{ code, path: '/data', value: expect.anything() }]) })
    await expectNoClassRows(owner, classId)
  })

  it.each(['active', 'archived'])('%s 班接上 OP-38 與 OP-39', async classStatus => {
    const converted = convertForImport(ruleSource())
    const { class_id: classId, id: ruleId } = converted.rows.rules[0]
    expect(await importConvertedClass(owner, converted, { ...importOptions, classStatus })).toMatchObject({ status: 'imported' })
    const save = saveRule(classId, { rule_id: ruleId, name: '虛構改名', amount: 47 }, 1)
    const retire = retireRule(classId, ruleId, classStatus === 'active' ? 2 : 1)
    const expected = classStatus === 'active' ? { status: 'committed', code: 'OK' } : { status: 'rejected', code: 'CLASS_ARCHIVED' }
    expect(await submit(owner, save)).toMatchObject(expected)
    expect(await submit(owner, retire)).toMatchObject(expected)
    const { rows } = await owner.query(`
      SELECT r.disabled, v.rev, v.name, v.amount, v.effective_at
      FROM ppt.rules r JOIN ppt.rule_versions v USING (class_id, rule_id)
      WHERE r.class_id = $1 AND r.rule_id = $2 ORDER BY v.rev
    `, [classId, ruleId])
    expect(rows[0]).toEqual({
      disabled: classStatus === 'active', rev: 1, name: ruleMarker, amount: '-123',
      effective_at: new Date('2026-11-14T16:00:00Z'),
    })
    if (classStatus === 'active') {
      expect(rows.slice(1)).toEqual([
        expect.objectContaining({ disabled: true, rev: 2, name: '虛構改名', amount: '47' }),
        expect.objectContaining({ disabled: true, rev: 3, name: '虛構改名', amount: '47' }),
      ])
    } else expect(rows).toHaveLength(1)
  })

  it('OP-14 改遲交使用匯入的事件規則、版本與扣分', async () => {
    const converted = convertForImport(ruleSource())
    const [{ class_id: classId, task_id: taskId, student_id: studentId }] = converted.rows.submissions
    expect(await importConvertedClass(owner, converted, importOptions)).toMatchObject({ status: 'imported' })
    const receipt = await submit(owner, setStatus({ classId, taskId, studentId }, 'late'))
    expect(receipt).toMatchObject({ status: 'committed', code: 'OK' })
    const { rows } = await owner.query(`
      SELECT e.rule_id, e.rule_rev, e.status, t.amount, t.rule_id = e.rule_id AND t.rule_rev = e.rule_rev AS same_rule,
        e.rule_id = ppt.class_default_id(e.class_id, 'rule', 'submission.late') AS default_id
      FROM ppt.effects e JOIN ppt.transactions t ON t.class_id = e.class_id AND t.transaction_id = e.root_transaction_id
      WHERE e.class_id = $1 AND e.subject_key = $2 AND e.event = 'submission.late'
    `, [classId, taskId])
    expect(rows).toEqual([{ rule_id: expect.any(String), rule_rev: 1, status: 'active', amount: '-17', same_rule: true, default_id: true }])
  })
})
