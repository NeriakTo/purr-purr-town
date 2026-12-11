import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'

async function read(path) {
  return readFile(new URL(path, import.meta.url), 'utf8')
}

test('總則及資料庫手冊以 Kevin 選 A 和 SQL 雙重授權為寫入依據', async () => {
  for (const document of await Promise.all([
    read('../../../docs/revamp/operation-contract/01-操作規格-v0.4-總則.md'),
    read('../../db-v2/README.md'),
  ])) {
    const policy = document.split('\n').find(line => line.includes('Kevin 2026-12-05') && line.includes('選 A'))
    expect(policy).toMatch(/MCP 內嵌網站/)
    expect(policy).toMatch(/小野只持權杖/)
    expect(policy).toMatch(/SQL.*權杖.*班級授權/)
  }
})

test('MCP 手冊列出十七支工具、SQL 鎖順序與獨立的使用時間更新', async () => {
  const document = await read('./README.md')
  expect([...document.matchAll(/^\| `([a-z_]+)` \|/gm)].map(([, name]) => name)).toEqual([
    'list_classes', 'get_comments', 'get_students', 'get_rules', 'get_tasks_and_submissions', 'get_agent_batches',
    'get_transactions', 'get_products', 'get_backpacks',
    'get_class_info', 'get_groups', 'get_announcements', 'get_seating',
    'get_jobs', 'get_duties', 'get_settings', 'submit_operations',
  ])
  expect(document).toMatch(/權杖.*`FOR SHARE`.*班級.*`FOR UPDATE`/)
  expect(document).toMatch(/`last_used_at`.*獨立交易/)
})
