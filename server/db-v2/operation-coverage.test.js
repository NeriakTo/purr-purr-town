import { readFile, readdir } from 'node:fs/promises'
import { expect, test } from 'vitest'

const root = new URL('./', import.meta.url)
const contract = new URL('../../docs/revamp/operation-contract/02-操作規格-v0.4-操作與點數.md', root)

function readOperations(document) {
  const rows = document.split('\n').filter(line => /^\| OP-\d{2} \| `/.test(line))
  expect(rows).toHaveLength(56)
  const operations = rows.map(line => {
    const columns = line.split('|').slice(1, -1).map(column => column.trim())
    expect(columns).toHaveLength(9)
    const [id, typeColumn, who, behavior, , , , undo] = columns
    const [, type] = typeColumn.match(/^`([a-z_.]+)`/)
    return { id, type, who, behavior, undo, removed: typeColumn.includes('已移除') }
  })
  expect(operations.filter(row => row.removed).map(row => row.id)).toEqual(['OP-48', 'OP-49'])
  return operations.filter(row => !row.removed)
}

function expectedDefinition({ id, type, who, behavior }) {
  const roleMap = { T: 'teacher', A: 'agent', S: 'scheduler', 系統: 'system' }
  const roles = who.split('、').map(role => roleMap[role.split('（')[0]]).sort()
  expect(roles).not.toContain(undefined)
  const expectMode = { 加: 'forbidden', 設: 'required', '設（例外）': 'per_item' }[behavior]
  expect(expectMode).toBeDefined()
  if (expectMode === 'per_item') expect(id).toBe('OP-08')
  return { type, roles, expectMode }
}

function parseDefinitions(sql) {
  const [, valueList] = sql.match(/FROM \(VALUES([\s\S]*?)\) AS definition\(type, roles, expect_mode\)/)
  return [...valueList.matchAll(/\('"([^"]+)"'::jsonb, ARRAY\[([^\]]+)\], '([^']+)'\)/g)]
    .map(([, type, roleList, expectMode]) => ({ type, roles: quotedValues(roleList).sort(), expectMode }))
}

function quotedValues(text) {
  return [...text.matchAll(/'([^']+)'/g)].map(([, value]) => value)
}

function caseTypes(sql, expression) {
  const start = sql.indexOf(expression)
  expect(start).toBeGreaterThanOrEqual(0)
  const body = sql.slice(start).split('END CASE;')[0]
  return [...body.matchAll(/\bWHEN\s+((?:'[^']+'(?:\s*,\s*)?)+)\s+THEN/g)]
    .flatMap(([, values]) => quotedValues(values))
}

function assessmentFunctionBody(sql, name) {
  const declaration = sql.split('CREATE OR REPLACE FUNCTION ppt.' + name + '(')[1]
  const body = declaration?.match(/AS \$fn\$([\s\S]*?)\$fn\$;/)?.[1]
  expect(body, `998 SQL 缺少 ${name} 的函式本體`).toBeDefined()
  return body.trim().replace(/\s+/g, ' ')
}

test('54 種操作與規格的角色、版本條件、分派及撤銷白名單逐項一致', async () => {
  const [document, definitions, submit, undo, assessmentSql, tagsSql, subjectsSql] = await Promise.all([
    readFile(contract, 'utf8'),
    readFile(new URL('sql/045-operation-input.sql', root), 'utf8'),
    readFile(new URL('sql/090-submit.sql', root), 'utf8'),
    readFile(new URL('sql/340-undo-operation.sql', root), 'utf8'),
    readFile(new URL('sql/998-comment-assessments.sql', root), 'utf8'),
    readFile(new URL('sql/999-teacher-comment-tags.sql', root), 'utf8'),
    readFile(new URL('sql/999-zi-subject-exemptions.sql', root), 'utf8'),
  ])
  const operations = readOperations(document)
  expect(operations).toHaveLength(54)
  const assessment = operations.find(({ id }) => id === 'OP-54')
  expect(assessment).toMatchObject({ type: 'comment_assessment.save', undo: '否（再改一次）' })
  const tags = operations.find(({ id }) => id === 'OP-55')
  expect(tags).toMatchObject({ type: 'comment_quick_tags.save', undo: '否（再改一次）' })
  const subjects = operations.find(({ id }) => id === 'OP-56')
  expect(subjects).toMatchObject({ type: 'student.set_exempt_subjects', undo: '否（再存一次）' })
  const originalOperations = operations.filter(({ id }) => !['OP-54', 'OP-55', 'OP-56'].includes(id))
  expect(originalOperations).toHaveLength(51)
  const byType = (left, right) => left.type.localeCompare(right.type)
  const originalDefinitions = parseDefinitions(definitions).sort(byType)
  expect(originalDefinitions).toEqual(originalOperations.map(expectedDefinition).sort(byType))

  const definition = assessmentFunctionBody(assessmentSql, 'operation_definition')
  const ownDefinition = definition.match(new RegExp([
    String.raw`^SELECT ARRAY\[([^\]]+)\], '([^']+)'::text WHERE p_type = '"([a-z_.]+)"'::jsonb`,
    String.raw`UNION ALL SELECT \* FROM operation_definition_before_assessment\(p_type\)`,
    String.raw`WHERE p_type IS DISTINCT FROM '"([a-z_.]+)"'::jsonb;$`,
  ].join(' ')))
  expect(ownDefinition, '998 的 operation_definition 須自行定義一種操作，並將其餘類型交給原函式').not.toBeNull()
  const [, roleList, expectMode, type, delegatedExcept] = ownDefinition
  expect(delegatedExcept).toBe(type)
  const assessmentDefinition = { type, roles: quotedValues(roleList).sort(), expectMode }
  expect(assessmentDefinition).toEqual(expectedDefinition(assessment))
  const tagsDefinition = assessmentFunctionBody(tagsSql, 'operation_definition').match(
    /^SELECT ARRAY\[([^\]]+)\], '([^']+)'::text WHERE p_type = '"([a-z_.]+)"'::jsonb UNION ALL SELECT \* FROM operation_definition_before_comment_quick_tags\(p_type\) WHERE p_type IS DISTINCT FROM '"([a-z_.]+)"'::jsonb;$/,
  )
  expect(tagsDefinition).not.toBeNull()
  const [, tagsRoles, tagsExpect, tagsType, tagsExcept] = tagsDefinition
  expect(tagsExcept).toBe(tagsType)
  const quickTagsDefinition = { type: tagsType, roles: quotedValues(tagsRoles).sort(), expectMode: tagsExpect }
  expect(quickTagsDefinition).toEqual(expectedDefinition(tags))
  const subjectsDefinition = assessmentFunctionBody(subjectsSql, 'operation_definition').match(
    /^SELECT ARRAY\[([^\]]+)\], '([^']+)'::text WHERE p_type = '"([a-z_.]+)"'::jsonb UNION ALL SELECT \* FROM operation_definition_before_exempt_subjects\(p_type\) WHERE p_type IS DISTINCT FROM '"([a-z_.]+)"'::jsonb;$/,
  )
  expect(subjectsDefinition).not.toBeNull()
  const [, subjectsRoles, subjectsExpect, subjectsType, subjectsExcept] = subjectsDefinition
  expect(subjectsExcept).toBe(subjectsType)
  const exemptSubjectsDefinition = { type: subjectsType, roles: quotedValues(subjectsRoles).sort(), expectMode: subjectsExpect }
  expect(exemptSubjectsDefinition).toEqual(expectedDefinition(subjects))
  expect([...originalDefinitions, assessmentDefinition, quickTagsDefinition, exemptSubjectsDefinition].sort(byType))
    .toEqual(operations.map(expectedDefinition).sort(byType))

  const originalTypes = originalOperations.map(({ type }) => type).sort()
  const types = operations.map(({ type }) => type).sort()
  const assessmentDispatch = {
    check_operation_input_and_target: [
      String.raw`^BEGIN IF p_op->>'type' = '([a-z_.]+)' THEN`,
      String.raw`IF EXISTS \([^;]+\) THEN PERFORM reject_operation\('[^']+'\); END IF;`,
      String.raw`PERFORM validate_operation_expect\(p_op\); PERFORM check_comment_assessment\(p_op\);`,
      String.raw`ELSE PERFORM check_operation_before_assessment\(p_op, p_actor\); END IF; END;$`,
    ],
    apply_operation: [
      String.raw`^BEGIN IF p_op->>'type' = '([a-z_.]+)' THEN RETURN apply_comment_assessment\(p_op\); END IF;`,
      String.raw`RETURN apply_operation_before_assessment\(p_op, p_actor, p_time\); END;$`,
    ],
  }
  for (const [name, patternParts] of Object.entries(assessmentDispatch)) {
    const body = submit.split('CREATE FUNCTION ppt.' + name + '(')[1]
    const cases = caseTypes(body, "CASE p_op->>'type'").sort()
    expect(cases).toEqual(originalTypes)

    const wrapper = assessmentFunctionBody(assessmentSql, name)
    const ownDispatch = wrapper.match(new RegExp(patternParts.join(' ')))
    expect(ownDispatch, `998 的 ${name} 須自行分派一種操作，並將其餘類型交給原函式`).not.toBeNull()
    expect(ownDispatch[1]).toBe(assessment.type)
    const tagsWrapper = assessmentFunctionBody(tagsSql, name)
    const tagsDispatch = name === 'apply_operation'
      ? /^BEGIN IF p_op->>'type' = '([a-z_.]+)' THEN RETURN apply_comment_quick_tags\(p_op, p_actor\); END IF; RETURN apply_operation_before_comment_quick_tags\(p_op, p_actor, p_time\); END;$/
      : /^BEGIN IF p_op->>'type' = '([a-z_.]+)' THEN IF EXISTS \([^;]+\) THEN PERFORM reject_operation\('[^']+'\); END IF; PERFORM validate_operation_expect\(p_op\); PERFORM check_comment_quick_tags\(p_op, p_actor\); ELSE PERFORM check_operation_input_and_target_before_comment_quick_tags\(p_op, p_actor\); END IF; END;$/
    const ownTagsDispatch = tagsWrapper.match(tagsDispatch)
    expect(ownTagsDispatch).not.toBeNull()
    expect(ownTagsDispatch[1]).toBe(tags.type)
    const subjectsWrapper = assessmentFunctionBody(subjectsSql, name)
    const subjectsDispatch = name === 'apply_operation'
      ? /^BEGIN IF p_op->>'type' = '([a-z_.]+)' THEN RETURN apply_student_change\(p_op\); END IF; RETURN apply_operation_before_exempt_subjects\(p_op, p_actor, p_time\); END;$/
      : /^BEGIN IF p_op->>'type' = '([a-z_.]+)' THEN IF EXISTS \([^;]+\) THEN PERFORM reject_operation\('[^']+'\); END IF; PERFORM validate_operation_expect\(p_op\); PERFORM check_student_change\(p_op\); ELSE PERFORM check_operation_input_and_target_before_exempt_subjects\(p_op, p_actor\); END IF; END;$/
    const ownSubjectsDispatch = subjectsWrapper.match(subjectsDispatch)
    expect(ownSubjectsDispatch).not.toBeNull()
    expect(ownSubjectsDispatch[1]).toBe(subjects.type)
    expect([...cases, ownDispatch[1], ownTagsDispatch[1], ownSubjectsDispatch[1]].sort()).toEqual(types)
  }
  const undoable = operations.filter(({ id, undo: cell }) => id === 'OP-16' || cell.startsWith('可'))
    .map(({ type }) => type).sort()
  expect(undoable).toHaveLength(14)
  expect(undoable).not.toContain(assessment.type)
  expect(caseTypes(undo, 'CASE p_target.type').sort()).toEqual(undoable)
})

test('03:376 對照表涵蓋建班和規格的十三種跨班查找，皆指向現有驗收', async () => {
  const readme = await readFile(new URL('README.md', root), 'utf8')
  const section = readme.split(/^## 03:376 跨班驗收\s*$/m)[1]?.split(/^## /m)[0]
  expect(section).toBeDefined()
  const matches = [...section.matchAll(/^\| (OP-\d{2}) \| `([^`]+\.test\.js)` \| ([^|]+) \|$/gm)]
  const expected = ['01', '16', '17', '19', '20', '21', '22', '23', '26', '27', '32', '50', '51', '53']
    .map(number => 'OP-' + number)
  expect([...new Set(matches.map(([, id]) => id))].sort()).toEqual(expected)
  await Promise.all(matches.map(async ([, , file, title]) => {
    const script = await readFile(new URL(file, root), 'utf8')
    expect(script).toContain("'" + title.trim() + "'")
  }))
})

test('03:385 與 03:414 每個資料庫測試套件皆註冊共用的收尾檢查', async () => {
  const files = (await readdir(root, { recursive: true })).filter(name => /\.test\.[jt]sx?$/.test(name))
  for (const file of files) {
    const source = await readFile(new URL(file, root), 'utf8')
    const suites = [...source.matchAll(/\bdescribeDatabase\s*\(/g)]
    if (!suites.length) continue
    expect([...source.matchAll(/\buseTestDatabase\s*\(/g)], file).toHaveLength(suites.length)
  }
})
