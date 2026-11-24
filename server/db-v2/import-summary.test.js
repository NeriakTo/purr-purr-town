import { expect, it } from 'vitest'
import { maskErrorPath, summarizeImport } from './import/summary.js'
import { commentSource } from './test-support/import-classroom-fixtures.js'
import { convertForImport } from './test-support/import-fixtures.js'

it.each([
  ['', ''],
  ['/data/students/7/comments/115-1/rawComment', '/data/students/7/comments/*/rawComment'],
  ['/data/settings/groupAliases/name', '/data/settings/groupAliases/*'],
  ['/data/settings/groupAliases/42', '/data/settings/groupAliases/*'],
  ['/data/settings/seatingChart/grid/0~10', '/data/settings/seatingChart/grid/*'],
  ['/data/settings/seatingChart/customObjects/12/label', '/data/settings/seatingChart/customObjects/12/label'],
  ['/data/settings/announcements/0/rotate', '/data/settings/announcements/0/rotate'],
  ['/options/teacherId/【虛構私有欄位】', '/options/teacherId/*'],
])('遮罩來源路徑 %s', (path, masked) => {
  expect(maskErrorPath(path)).toBe(masked)
})

it('錯誤路徑與核對差異各截取 50 筆，總數完整且移除差異鍵', () => {
  const converted = convertForImport(commentSource())
  const errors = Array.from({ length: 53 }, (_, index) => ({
    code: 'TEST_ERROR', path: '/data/students/' + index + '/name', value: '【虛構原值】',
  }))
  const mismatches = Array.from({ length: 52 }, () => ({
    table: 'groups', field: 'name', kind: 'different', key: { group_key: '【虛構小組鍵】' },
  }))
  const result = { status: 'imported', errors, notices: [], counts: {} }
  const verification = { ok: false, checked: {}, mismatches }
  expect(summarizeImport('測試庫', converted, result, verification)).toMatchObject({
    error_counts: { TEST_ERROR: 53 },
    error_paths: errors.slice(0, 50).map(item => item.path),
    verification: {
      ok: false, checked: {}, mismatch_count: 52,
      mismatches: mismatches.slice(0, 50).map(({ table, field, kind }) => ({ table, field, kind })),
    },
  })
})
