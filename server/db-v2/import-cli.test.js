import { beforeAll, expect, it, vi } from 'vitest'
import { runImportCli } from './import/cli.js'
import { commentSource, expectNoClassRows } from './test-support/import-classroom-fixtures.js'
import { convertForImport, importDecisions, importOptions, importStudent } from './test-support/import-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const marker = '【虛構標記甲】'

function cliArgs(database) {
  const args = [
    '<來源檔>', '--teacher-id', importOptions.teacherId, '--class-status', importOptions.classStatus,
    '--decisions', JSON.stringify(importDecisions),
  ]
  if (database !== undefined) args.push('--database', database)
  return args
}

async function run(args, { source = commentSource(), openConnection = vi.fn() } = {}) {
  const stdout = { write: vi.fn() }
  const stderr = { write: vi.fn() }
  const code = await runImportCli(args, { readSource: async () => source, openConnection, stdout, stderr })
  const output = stdout.write.mock.calls.map(([value]) => value).join('')
  const errors = stderr.write.mock.calls.map(([value]) => value).join('')
  expect(output + errors).not.toContain(marker)
  expect(stdout.write.mock.calls.length).toBeLessThanOrEqual(1)
  return { code, summary: output ? JSON.parse(output) : null, errors }
}

function markedSource() {
  const source = commentSource()
  const { data } = source
  const [student] = data.students
  const settings = data.settings
  source.className = data.className = data.teacher = student.name = marker
  student.group = marker
  settings.groupAliases = { [marker]: marker }
  settings.announcements[0].text = settings.announcements[0].color = marker
  Object.assign(student.comments['115-1'], {
    rawComment: marker, polishedComment: marker, motto: marker, analysis: marker, errorMessage: marker,
  })
  settings.seatingChart.customObjects[0].label = marker
  return source
}

it.each([undefined, '', 'postgres', 'template0', 'template1'])(
  '拒絕缺漏、空白或保留目標庫名 %s，且不開連線', async (database) => {
    const openConnection = vi.fn()
    expect(await run(cliArgs(database), { openConnection })).toEqual({
      code: 2, summary: null, errors: 'IMPORT_ARGUMENTS_INVALID\n',
    })
    expect(openConnection).not.toHaveBeenCalled()
  },
)

it('決定格式錯誤在讀來源和開連線前回固定碼', async () => {
  const args = cliArgs('測試庫')
  args[args.indexOf('--decisions') + 1] = JSON.stringify({ openingAdjustment: true })
  const readSource = vi.fn()
  const openConnection = vi.fn()
  const stderr = { write: vi.fn() }
  expect(await runImportCli(args, { readSource, openConnection, stderr })).toBe(2)
  expect(stderr.write.mock.calls).toEqual([['IMPORT_DECISIONS_INVALID\n']])
  expect(readSource).not.toHaveBeenCalled()
  expect(openConnection).not.toHaveBeenCalled()
})

it.each([[undefined], ['42501']])('查詢例外只印固定碼與可用的 SQLSTATE %s', async (sqlstate) => {
  const close = vi.fn()
  const client = {
    query: async () => { throw Object.assign(new Error(marker), { code: sqlstate }) },
  }
  expect(await run(cliArgs('測試庫'), { openConnection: async () => ({ client, close }) })).toEqual({
    code: 2, summary: null, errors: 'IMPORT_DATABASE_ERROR' + (sqlstate ? ' ' + sqlstate : '') + '\n',
  })
  expect(close).toHaveBeenCalledTimes(1)
})

it.each([
  ['角色不符', 'ppt_web', 'ppt.migration_batches', 'IMPORT_ROLE_MISMATCH', 3],
  ['缺批次表', 'ppt_owner', null, 'IMPORT_BATCH_TABLE_MISSING', 4],
])('%s時停止目標庫檢查且不送寫入', async (_label, role, batchTable, error, queryCount) => {
  const database = '測試庫'
  const replies = [{ database }, undefined, { role }, { batch_table: batchTable }]
  const client = { query: vi.fn(async () => ({ rows: [replies.shift()] })) }
  expect(await run(cliArgs(database), { openConnection: async () => ({ client, close() {} }) })).toEqual({
    code: 2, summary: null, errors: error + '\n',
  })
  expect(client.query.mock.calls.map(([sql]) => sql)).toEqual([
    'SELECT current_database() AS database',
    'SET ROLE ppt_owner',
    'SELECT current_user AS role',
    "SELECT to_regclass('ppt.migration_batches') AS batch_table",
  ].slice(0, queryCount))
})

describeDatabase('匯入命令列', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function openConnection() {
    return { client: await database().connect(), close() {} }
  }

  it('成功與重送只印白名單，且兩次核對一致', async () => {
    const source = markedSource()
    source.data.students.push(importStudent(null, { seatNumber: 8 }))
    const args = cliArgs(database().name)
    const first = await run(args, { openConnection, source })
    const counts = {
      classes: 1, class_ownership: 1, migration_batches: 1, students: 2, accounts: 2, transactions: 0,
      groups: 1, announcements: 1, seating: 1, comments: 1, tasks: 0, submissions: 0, effects: 0,
      rules: 6, rule_versions: 6, settings_entries: 5, products: 6, inventory_items: 0, jobs: 3, daily_duties: 0,
    }
    const converted = convertForImport(source)
    expect(first).toEqual({
      code: 0, errors: '',
      summary: {
        database: database().name, status: 'imported', mode: 'trial',
        class_id: converted.rows.classes[0].id, batch_id: converted.rows.migration_batches[0].id,
        converter_version: converted.report.converter_version, importer_version: 'v2-import-r8',
        converter_row_counts: {
          classes: 1, students: 2, accounts: 2, transactions: 0, groups: 1, announcements: 1, seats: 1, comments: 1, tasks: 0, submissions: 0, effects: 0,
          rules: 0, settings_entries: 3, products: 0, inventory_items: 0, jobs: 0, job_assignments: 0, daily_duties: 0,
        },
        counts, error_counts: {}, error_paths: [], notice_counts: { MISSING_SEAT_NUMBER: 1 },
        duplicate_seat_numbers: [], legacy_seat_only_count: 1, seating_source: 'source',
        verification: { ok: true, checked: counts, mismatch_count: 0, mismatches: [] },
      },
    })
    expect(await run(args, { openConnection, source })).toEqual({
      code: 0, errors: '', summary: { ...first.summary, status: 'already_imported', counts: {} },
    })
  })

  it('重複座號拒絕時摘要省去名稱提示的原值，整班零列', async () => {
    const source = markedSource()
    source.data.students.push(importStudent('001', { name: marker + '字'.repeat(101 - [...marker].length) }))
    const { code, summary, errors } = await run(cliArgs(database().name), { openConnection, source })
    expect(code).toBe(1)
    expect(errors).toBe('')
    expect(summary).toMatchObject({
      status: 'rejected', counts: {}, verification: null,
      error_counts: { DUPLICATE_SEAT_NUMBER: 1 }, error_paths: ['/data/students'],
      notice_counts: { STUDENT_NAME_TOO_LONG: 1 },
      duplicate_seat_numbers: [{ seat_number: 1, student_paths: ['/data/students/0', '/data/students/1'] }],
    })
    await expectNoClassRows(owner, summary.class_id)
  })

  it('轉換遭拒時也保留錯誤碼，並遮罩學期鍵和未知欄位', async () => {
    const source = markedSource()
    const student = source.data.students[0]
    student.comments = { [marker]: { [marker]: marker } }
    const { code, summary, errors } = await run(cliArgs(database().name), { openConnection, source })
    expect(code).toBe(1)
    expect(errors).toBe('')
    expect(summary.error_counts).toEqual({ UNKNOWN_FIELD: 1, UNKNOWN_COMMENT_SEMESTER: 1, NOT_READY_FOR_IMPORT: 1 })
    expect(summary.error_paths).toEqual(expect.arrayContaining([
      '/data/students/0/comments/*', '/data/students/0/comments/*/*',
    ]))
    await expectNoClassRows(owner, summary.class_id)
  })

  it('實際庫名和明示目標不同時回 2，整班零列', async () => {
    const source = markedSource()
    const classId = convertForImport(source).rows.classes[0].id
    expect(await run(cliArgs('測試庫'), { openConnection, source })).toEqual({
      code: 2, summary: null, errors: 'IMPORT_DATABASE_MISMATCH\n',
    })
    await expectNoClassRows(owner, classId)
  })

  it('已匯入班級核對不一致時回 1，差異只印表名欄位及類型', async () => {
    const source = markedSource()
    delete source.data.settings.seatingChart
    const args = cliArgs(database().name)
    const imported = await run(args, { openConnection, source })
    expect(imported).toMatchObject({ code: 0, summary: { seating_source: 'default' } })
    await owner.query('UPDATE ppt.groups SET name = $2 WHERE class_id = $1', [imported.summary.class_id, '【虛構其他別名】'])
    const verified = await run(args, { openConnection, source })
    expect(verified).toEqual({
      code: 1, errors: '',
      summary: {
        ...imported.summary,
        status: 'already_imported', counts: {},
        verification: {
          ok: false, checked: imported.summary.counts, mismatch_count: 1,
          mismatches: [{ table: 'groups', field: 'name', kind: 'different' }],
        },
      },
    })
  })
})
