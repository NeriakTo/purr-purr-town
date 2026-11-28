import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass, verifyImportedClass } from './import/index.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { ruleSource } from './test-support/import-rule-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('舊班規則、版本及設定核對', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importRules(changeVersions) {
    const converted = convertForImport(ruleSource())
    const { id: ruleId } = converted.rows.rules[0]
    const client = {
      query(sql, args) {
        if (changeVersions && sql.includes('INSERT INTO ppt.rule_versions (')) {
          const versions = JSON.parse(args[0])
          changeVersions(versions.find(row => row.rule_id === ruleId))
          return owner.query(sql, [JSON.stringify(versions)])
        }
        return owner.query(sql, args)
      },
    }
    const result = await importConvertedClass(client, converted, importOptions)
    expect(result.status).toBe('imported')
    return { converted, classId: result.class_id, counts: result.counts, ruleId }
  }

  it('三表計數吻合，切換日臺灣零時在另一個時區仍核對相同', async () => {
    const { converted, counts } = await importRules(row => { row.effective_at = '2026-11-14T16:00:00Z' })
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: true, checked: { ...counts, rules: 4, rule_versions: 4, settings_entries: 7 }, mismatches: [],
    })
  })

  it('規則版本的金額與生效時間異動回報 different 及完整主鍵', async () => {
    const { converted, classId, ruleId } = await importRules(row => {
      row.amount += 1
      row.effective_at = '2026-11-14T16:00:01Z'
    })
    const { ok, mismatches } = await verifyImportedClass(owner, converted, importOptions)
    expect(ok).toBe(false)
    expect(mismatches).toEqual(['amount', 'effective_at'].map(field => ({
      table: 'rule_versions', key: { class_id: classId, rule_id: ruleId, rev: 1 }, field, kind: 'different',
    })))
  })

  it('規則與設定竄改、設定少列與多列回報正確差異及主鍵', async () => {
    const { converted, classId, counts, ruleId } = await importRules()
    await owner.query('UPDATE ppt.rules SET disabled = true WHERE class_id = $1 AND rule_id = $2', [classId, ruleId])
    await owner.query("UPDATE ppt.settings_entries SET value = '[]' WHERE class_id = $1 AND key = 'currency'", [classId])
    await owner.query("DELETE FROM ppt.settings_entries WHERE class_id = $1 AND key = 'shopMeta'", [classId])
    await owner.query("INSERT INTO ppt.settings_entries (class_id, key, value) VALUES ($1, 'agentLimits', '{}')", [classId])

    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: false, checked: { ...counts, settings_entries: 6 },
      mismatches: [
        { table: 'rules', key: { class_id: classId, rule_id: ruleId }, field: 'disabled', kind: 'different' },
        { table: 'settings_entries', key: { class_id: classId, key: 'agentLimits' }, field: null, kind: 'extra' },
        { table: 'settings_entries', key: { class_id: classId, key: 'currency' }, field: 'value', kind: 'different' },
        { table: 'settings_entries', key: { class_id: classId, key: 'shopMeta' }, field: null, kind: 'missing' },
      ],
    })
  })
})
