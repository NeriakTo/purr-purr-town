import { insertRows } from './write-schoolwork.js'

export const ruleColumns = ['class_id', 'rule_id', 'kind', 'event', 'disabled', 'rev', 'last_op_id']
export const ruleVersionColumns = ['class_id', 'rule_id', 'rev', 'name', 'amount', 'icon', 'category', 'effective_at']
export const settingColumns = ['class_id', 'key', 'value', 'rev', 'last_op_id']

export async function insertConfiguration(client, plan) {
  const rules = await insertRows(client, 'rules', ruleColumns, plan.rules)
  const rule_versions = await insertRows(client, 'rule_versions', ruleVersionColumns, plan.rule_versions)
  const settings_entries = await insertRows(client, 'settings_entries', settingColumns, plan.settings_entries)
  return { rules, rule_versions, settings_entries }
}

export async function checkWrittenRules(client, plan) {
  const { rows } = await client.query(`
    SELECT 'WRITTEN_RULE_VERSIONS_MISMATCH' AS code, r.rule_id AS value
    FROM ppt.rules r LEFT JOIN ppt.rule_versions v USING (class_id, rule_id)
    WHERE r.class_id = $1
    GROUP BY r.rule_id, r.rev
    HAVING r.rev <> 1 OR count(v.rev) <> 1 OR count(*) FILTER (WHERE v.rev = 1) <> 1
    UNION ALL
    SELECT 'WRITTEN_RULE_EVENTS_MISMATCH', event::text
    FROM ppt.rules WHERE class_id = $1 AND kind = 'event'
    GROUP BY event HAVING count(*) > 1
    ORDER BY code, value
  `, [plan.class_id])
  return rows.map(row => ({ ...row, path: plan.classRow.source_path }))
}
