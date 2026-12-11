import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { addClass, operationCount } from './test-support/operations.js'
import { commitOperation, createTask, operation, updateTask } from './test-support/schoolwork.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const run = promisify(execFile)
const script = fileURLToPath(new URL('./exempt-rule-report.js', import.meta.url))
const root = fileURLToPath(new URL('../../', import.meta.url))

function report(classId, output, url = '') {
  return run(process.execPath, [script, '--class', classId, '--output', output], {
    cwd: tmpdir(),
    env: { ...process.env, PPT_EXEMPT_RULE_REPORT_DATABASE_URL: url },
  })
}

function testUrl(databaseName) {
  const url = new URL(process.env.PPT_TEST_DATABASE_URL)
  url.pathname = '/' + databaseName
  url.searchParams.delete('database')
  url.searchParams.delete('dbname')
  return url.toString()
}

async function withOutput(checkOutput) {
  const directory = await mkdtemp(join(tmpdir(), 'ppt-exempt-rule-report-'))
  try {
    await checkOutput(join(directory, 'report.md'), directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('拒絕倉庫內及透過外部符號連結指回倉庫的輸出路徑', async () => {
  await withOutput(async (_, directory) => {
    const target = join(root, 'server', 'exempt-report-' + randomUUID() + '.md')
    const alias = join(directory, 'alias')
    await symlink(join(root, 'server'), alias)
    for (const output of [target, join(alias, basename(target))]) {
      await expect(report('假班', output)).rejects.toMatchObject({
        code: 1, stderr: expect.stringContaining('輸出只允許倉庫外或根目錄的 .nx-out/'),
      })
      await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })
})

async function seedRules(client, classId, studentId, rules, subjects) {
  await client.query(`
    UPDATE ppt.students SET exempt_rules = $3, exempt_subjects = $4
    WHERE class_id = $1 AND student_id = $2
  `, [classId, studentId, JSON.stringify(rules), JSON.stringify(subjects)])
}

async function snapshot(client) {
  return {
    operations: await operationCount(client),
    students: (await client.query('SELECT * FROM ppt.students ORDER BY class_id, student_id')).rows,
    submissions: (await client.query('SELECT * FROM ppt.submissions ORDER BY class_id, task_id, student_id')).rows,
  }
}

describeDatabase('舊關鍵字規則轉換報表', () => {
  const database = useTestDatabase()

  test('假班逐列比對三節、無學生姓名且資料庫前後相同', async () => {
    const { name, client } = database()
    const { classId, studentIds: [first, second] } = await addClass(client, {
      classId: 'exb-fixture', students: ['enrolled', 'enrolled'],
    })
    await seedRules(client, classId, first, [
      { keyword: ' 國語 ', taskType: '作業' }, { keyword: '數學', taskType: '考試' },
    ], ['國語', '數學'])
    await seedRules(client, classId, second, [
      { keyword: '直笛', taskType: '攜帶物品' }, { keywords: ['直笛'], taskTypes: ['攜帶物品'] },
    ], ['音樂'])
    await commitOperation(client, operation(classId, 'setting.set', { key: 'currentSemester', value: '115-1' }, { rev: 0 }))

    const publish = (title, task_type, fields = {}) => commitOperation(client, createTask(classId, {
      title, task_type, ...fields,
    }))
    await publish('複習 國語 課文', '作業', { subject: '國語', published_on: '2026-11-10' })
    const math = await publish('數學小考', '考試', { subject: '數學', published_on: '2026-11-11' })
    await commitOperation(client, updateTask(classId, math.changes[0].key.task_id, { title: '小考補發' }))
    await commitOperation(client, operation(classId, 'submission.set_status', {
      task_id: math.changes[0].key.task_id, student_id: first, status: 'on_time',
    }, { rev: 1 }))
    await publish('帶直笛', '攜帶物品', { subject: '音樂', published_on: '2026-11-12' })
    await publish('合奏練習', '作業', { subject: '音樂', published_on: '2026-11-13' })
    await publish('舊學期數學', '考試', { subject: '數學', published_on: '2026-07-10' })
    const manual = await publish('國語手動免交', '作業')
    await commitOperation(client, operation(classId, 'submission.set_status', {
      task_id: manual.changes[0].key.task_id, student_id: first, status: 'exempt',
    }, { rev: 1 }))
    const other = await addClass(client)
    await seedRules(client, other.classId, other.studentId, [{ keyword: '英語', taskType: '作業' }], ['英語'])
    await commitOperation(client, createTask(other.classId, { title: '別班英語', subject: '英語' }))

    const before = await snapshot(client)
    await withOutput(async output => {
      const deliveryPath = process.env.PPT_EXEMPT_RULE_REPORT_FIXTURE_OUTPUT || output
      await report(classId, deliveryPath, testUrl(name))
      const markdown = await readFile(deliveryPath, 'utf8')
      const [rules, submissions, totals] = markdown.split(/^## /m).slice(1)
      expect(rules.split('\n').filter(line => /^\| \d/.test(line))).toEqual([
        '| 1 | 1 | &#32;國語&#32; | 作業 | 可轉成：國語。原本只限作業類型，改成科目後這一科所有類型都免交 |',
        '| 1 | 2 | 數學 | 考試 | 可轉成：數學。原本只限考試類型，改成科目後這一科所有類型都免交 |',
        '| 2 | 1 | 直笛 | 攜帶物品 | 待 Kevin 決定 |',
        '| 2 | 2 | — | — | 待 Kevin 決定（形狀不符）：{"keywords": &#91;"直笛"&#93;, "taskTypes": &#91;"攜帶物品"&#93;} |',
      ])
      expect(submissions.split('\n').filter(line => /^### | \| \d{4}-\d{2}-\d{2} \| /.test(line))).toEqual([
        '### 1 號｜規則 1（國語／作業）',
        '| 複習 國語 課文 | 作業 | 2026-11-10 | 建立操作 |',
        '### 1 號｜規則 2（數學／考試）',
        '| 小考補發 | 考試 | 2026-11-11 | 建立收據（繳交列後來變更） |',
        '### 2 號｜規則 1（直笛／攜帶物品）',
        '| 帶直笛 | 攜帶物品 | 2026-11-12 | 建立操作 |',
        '### 2 號｜無相符舊規則',
        '| 合奏練習 | 作業 | 2026-11-13 | 建立操作 |',
      ])
      expect(totals.trim().split('\n').filter(line => line.startsWith('- '))).toEqual([
        '- 規則總數：4',
        '- 可轉成科目：2',
        '- 待 Kevin 決定：2',
        '- 本學期自動免交：4',
      ])
      expect(markdown).not.toMatch(/號村民|舊學期數學|國語手動免交|別班英語/)
    })
    expect(await snapshot(client)).toEqual(before)
  }, 15000)

  test('用班級自訂科目做逐字比對，保留異形規則原文', async () => {
    const { name, client } = database()
    const { classId, studentId } = await addClass(client)
    await commitOperation(client, operation(classId, 'setting.set', { key: 'subjects', value: ['音樂'] }, { rev: 0 }))
    await seedRules(client, classId, studentId, [
      { keyword: '國語', taskType: '作業' }, { keyword: '音樂', taskType: '作業' },
      { keyword: '音樂課', taskType: '作業' }, ['音樂|直笛'],
    ], [])
    await withOutput(async output => {
      await report(classId, output, testUrl(name))
      const markdown = await readFile(output, 'utf8')
      expect(markdown).toContain('| 1 | 1 | 國語 | 作業 | 待 Kevin 決定 |')
      expect(markdown).toContain('| 1 | 2 | 音樂 | 作業 | 可轉成：音樂。')
      expect(markdown).toContain('| 1 | 3 | 音樂課 | 作業 | 待 Kevin 決定 |')
      expect(markdown).toContain('（形狀不符）：&#91;"音樂&#124;直笛"&#93;')
    })
  })

  test('班級不存在時拒絕且不建立報表', async () => {
    await withOutput(async output => {
      await expect(report(randomUUID(), output, testUrl(database().name))).rejects.toMatchObject({
        code: 1, stderr: expect.stringContaining('找不到指定班級'),
      })
      await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  test('資料庫不存在時回報失敗且不建立報表', async () => {
    await withOutput(async output => {
      await expect(report('假班', output, testUrl(randomUUID()))).rejects.toMatchObject({
        code: 1, stderr: expect.stringContaining('資料庫讀取失敗（3D000）'),
      })
      await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })
})
