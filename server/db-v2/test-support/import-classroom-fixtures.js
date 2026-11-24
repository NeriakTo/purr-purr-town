import { expect } from 'vitest'
import { importSource, importStudent } from './import-fixtures.js'

export function classroomSource() {
  const source = importSource([importStudent(1, { group: '測試01' })])
  source.data.settings = {
    groupAliases: { 測試01: '【虛構小組】' },
    announcements: [{ text: '【虛構公告】', color: '測試01', rotate: 15.5 }],
  }
  return source
}

export function seatingSource() {
  const source = classroomSource()
  source.data.settings.seatingChart = {
    rows: 5, cols: 7, perspective: 'student',
    grid: { '0-0': source.data.students[0].id },
    objects: { '1-1': '測試01' },
    customObjects: [{ id: '測試01', label: '【虛構物件】' }],
  }
  return source
}

export async function expectNoClassRows(client, classId) {
  const { rows: tables } = await client.query(`
    SELECT format('%I.%I', schemaname, tablename) AS qualified
    FROM pg_catalog.pg_tables WHERE schemaname = 'ppt'
  `)
  expect(tables).toContainEqual({ qualified: 'ppt.migration_batches' })
  for (const { qualified } of tables) {
    const { rows } = await client.query(`SELECT 1 FROM ${qualified} WHERE class_id = $1`, [classId])
    expect(rows, qualified).toEqual([])
  }
}
