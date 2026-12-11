import { realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import pg from 'pg'

const defaultSubjects = ['國語', '數學', '英語', '社會', '自然']

function within(directory, path) {
  const difference = relative(directory, path)
  return difference !== '..' && !difference.startsWith('..' + sep) && !isAbsolute(difference)
}

async function reportPath(output) {
  const root = await realpath(new URL('../../', import.meta.url))
  const reportDirectory = join(root, '.nx-out')
  const requested = resolve(output)
  const permitted = path => !within(root, path) || (path !== reportDirectory && within(reportDirectory, path))
  const error = '輸出只允許倉庫外或根目錄的 .nx-out/'
  if (!permitted(requested)) throw new Error(error)
  const path = join(await realpath(dirname(requested)), basename(requested))
  if (!permitted(path)) throw new Error(error)
  return path
}

async function readReport(client, classId) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try {
    const { rows: [settings] } = await client.query(`
      SELECT subjects.value AS subjects,
        coalesce(term.value #>> '{}',
          ppt.semester_at((current_timestamp AT TIME ZONE 'Asia/Taipei')::date)) AS semester
      FROM ppt.classes AS class
      LEFT JOIN ppt.settings_entries AS subjects ON subjects.class_id = class.class_id AND subjects.key = 'subjects'
      LEFT JOIN ppt.settings_entries AS term ON term.class_id = class.class_id AND term.key = 'currentSemester'
      WHERE class.class_id = $1
    `, [classId])
    if (!settings) return null

    const { rows: rules } = await client.query(`
      SELECT s.student_id, s.seat_number, item.ord::int AS rule_number, item.rule, item.rule::text AS raw_rule
      FROM ppt.students AS s
      CROSS JOIN LATERAL jsonb_array_elements(s.exempt_rules) WITH ORDINALITY AS item(rule, ord)
      WHERE s.class_id = $1
      ORDER BY s.seat_number, s.student_id, item.ord
    `, [classId])

    const { rows: submissions } = await client.query(`
      WITH creations AS MATERIALIZED (
        SELECT t.class_id, t.task_id, t.title, t.task_type, t.published_on,
          op.op_id, op.payload->>'title' AS original_title, op.payload->>'task_type' AS original_type,
          op.receipt->'changes' AS changes
        FROM ppt.tasks AS t
        JOIN ppt.operations AS op ON op.class_id = t.class_id AND op.payload->>'task_id' = t.task_id
          AND op.type = 'task.create' AND op.status = 'committed'
        WHERE t.class_id = $1 AND t.semester = $2
      ), initial_exemptions AS (
        SELECT t.task_id, entry.change #>> '{key,student_id}' AS student_id
        FROM creations AS t
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(t.changes) = 'array' THEN t.changes ELSE '[]'::jsonb END
        ) AS entry(change)
        WHERE entry.change->>'entity' = 'submission' AND entry.change->>'prev_rev' = '0'
          AND entry.change #>> '{key,task_id}' = t.task_id
          AND entry.change #>> '{value,status}' = 'exempt'
      )
      SELECT s.student_id, st.seat_number, t.title, t.task_type, t.original_title, t.original_type,
        to_char(t.published_on, 'YYYY-MM-DD') AS published_on,
        (s.status = 'exempt' AND s.last_op_id = t.op_id) IS TRUE AS unchanged,
        s.last_op_id IS DISTINCT FROM t.op_id
          AND jsonb_typeof(t.changes) IS DISTINCT FROM 'array' AS missing_evidence
      FROM creations AS t
      JOIN ppt.submissions AS s USING (class_id, task_id)
      JOIN ppt.students AS st USING (class_id, student_id)
      LEFT JOIN initial_exemptions AS initial USING (task_id, student_id)
      WHERE (s.status = 'exempt' AND s.last_op_id = t.op_id) OR initial.student_id IS NOT NULL
        OR (s.last_op_id IS DISTINCT FROM t.op_id AND jsonb_typeof(t.changes) IS DISTINCT FROM 'array')
      ORDER BY st.seat_number, s.student_id, t.published_on, t.task_id
    `, [classId, settings.semester])
    return { settings, rules, submissions }
  } finally {
    await client.query('ROLLBACK')
  }
}

function cell(value) {
  return String(value).replace(/^[ ]+|[ ]+$|[&<>\\|`*_[\]~\r\n\t]/g, part =>
    Array.from(part, character => '&#' + character.charCodeAt(0) + ';').join(''))
}

function tableRow(...values) {
  return '| ' + values.map(cell).join(' | ') + ' |'
}

function validRule(rule) {
  return rule !== null && typeof rule === 'object' && Object.keys(rule).length === 2
    && typeof rule.keyword === 'string' && typeof rule.taskType === 'string'
}

function renderReport(classId, { settings, rules, submissions }) {
  const subjects = settings.subjects ?? defaultSubjects
  const lines = [
    '# 舊關鍵字規則轉換報表', '', '班級 ' + cell(classId) + '｜學期 ' + cell(settings.semester), '',
    '## 一、舊規則轉換', '',
    '| 座號 | 規則 | 關鍵字 | 任務類型 | 轉換結果 |',
    '| --- | --- | --- | --- | --- |',
  ]
  const rulesByStudent = new Map()
  let convertible = 0
  for (const { student_id, seat_number, rule_number, rule, raw_rule } of rules) {
    if (!validRule(rule)) {
      lines.push(tableRow(seat_number, rule_number, '—', '—', '待 Kevin 決定（形狀不符）：' + raw_rule))
      continue
    }
    const { keyword, taskType } = rule
    const subject = keyword.trim()
    const matches = subjects.includes(subject)
    if (matches) convertible++
    const result = matches
      ? '可轉成：' + subject + '。原本只限' + taskType + '類型，改成科目後這一科所有類型都免交'
      : '待 Kevin 決定'
    lines.push(tableRow(seat_number, rule_number, keyword, taskType, result))
    if (!rulesByStudent.has(student_id)) rulesByStudent.set(student_id, [])
    rulesByStudent.get(student_id).push({ number: rule_number, keyword, taskType })
  }

  lines.push('', '## 二、本學期建立時自動免交', '',
    '依發布當時的標題和任務類型對照現存舊規則。符合多條時合列，每組作業與學生只計一筆。')
  const groupsByStudent = new Map()
  for (const submission of submissions) {
    const { student_id, original_title, original_type } = submission
    const matches = (rulesByStudent.get(student_id) ?? []).filter(rule => rule.keyword
      && rule.taskType === original_type && original_title.toLowerCase().includes(rule.keyword.toLowerCase()))
    const key = matches.map(rule => rule.number).join(',')
    if (!groupsByStudent.has(student_id)) groupsByStudent.set(student_id, new Map())
    const groups = groupsByStudent.get(student_id)
    if (!groups.has(key)) groups.set(key, { seat: submission.seat_number, matches, submissions: [] })
    groups.get(key).submissions.push(submission)
  }

  if (!submissions.length) lines.push('', '本學期沒有可查證的自動免交紀錄。')
  for (const groups of groupsByStudent.values()) {
    for (const group of groups.values()) {
      const label = group.matches.map(({ number, keyword, taskType }) =>
        '規則 ' + number + '（' + cell(keyword.trim()) + '／' + cell(taskType) + '）').join('、')
      lines.push('', '### ' + group.seat + ' 號｜' + (label || '無相符舊規則'), '',
        '| 作業名稱 | 任務類型 | 發布日 | 判定依據 |', '| --- | --- | --- | --- |')
      for (const { title, task_type, published_on, unchanged } of group.submissions) {
        lines.push(tableRow(title, task_type, published_on, unchanged ? '建立操作' : '建立收據（繳交列後來變更）'))
      }
    }
  }

  lines.push('', '## 三、統計', '',
    '- 規則總數：' + rules.length,
    '- 可轉成科目：' + convertible,
    '- 待 Kevin 決定：' + (rules.length - convertible),
    '- 本學期自動免交：' + submissions.length, '')
  return lines.join('\n')
}

async function main() {
  const { values } = parseArgs({ options: { class: { type: 'string' }, output: { type: 'string' } } })
  if (!values.class?.trim() || !values.output?.trim()) throw new Error('須指定 --class 和 --output')
  const output = await reportPath(values.output)
  const connectionString = process.env.PPT_EXEMPT_RULE_REPORT_DATABASE_URL
  if (!connectionString) throw new Error('須設定 PPT_EXEMPT_RULE_REPORT_DATABASE_URL')

  let data
  let client
  try {
    client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 })
    await client.connect()
    data = await readReport(client, values.class)
  } catch (error) {
    const code = /^[A-Z0-9]{5}$/.test(error.code) ? '（' + error.code + '）' : ''
    throw new Error('資料庫讀取失敗' + code)
  } finally {
    if (client) await client.end()
  }
  if (!data) throw new Error('找不到指定班級')
  if (data.submissions.some(row => row.missing_evidence)) throw new Error('建立收據缺失，無法確認變更過的繳交列')
  await writeFile(output, renderReport(values.class, data), { flag: 'wx', mode: 0o600 })
}

main().catch(error => {
  console.error(error.code === 'EEXIST' ? '輸出檔已存在，請指定新路徑' : error.message)
  process.exitCode = 1
})
