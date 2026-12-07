import { expect, test } from '@playwright/test'
import {
  actionRow, agentRows, announcement, batch, button, cases, details, diff, enterClassroomHistory, expand, group,
  member, openClassroomHistory, originalAnnouncement, privateRule, removed, secondGroup, student,
} from './agent-history-classroom-fixture.js'

test('班級明細只顯示白名單內有變的欄位，免交規則只顯示條數', async ({ page }) => {
  await enterClassroomHistory(page, { batches: [batch('合成課堂批次', cases), batch('合成同值批次', [
    member('group.save', [], { group: secondGroup }),
    member('announcement.save', [], { announcement }),
    member('announcement.save', [diff('color', 'white', '#FFFFFF'), diff('rotation', 2, 12)], { announcement }),
    member('student.set_exempt_rules', [diff('exempt_rules', [privateRule], [{ ...privateRule, keyword: '合成另一關鍵字' }])],
      { student: student(5) }),
  ])] })
  const root = await openClassroomHistory(page)
  await expect(root.getByRole('table', { name: '前後值' })).toHaveCount(0)
  const card = await expand(root, '合成課堂批次')
  const values = (action, field) => details(actionRow(card, action)).getByRole('row').filter({
    has: card.getByRole('rowheader', { name: field, exact: true }),
  })
  await expect(values('改村莊基本資訊', '村莊別名').getByRole('cell')).toHaveText(['合成原別名', '（空白）'])
  await expect(values('改村莊基本資訊', '村長姓名').getByRole('cell')).toHaveText(['合成原村長', '（空白）'])
  await expect(values('改村莊基本資訊', '學年度').getByRole('cell')).toHaveText(['114', '115'])
  await expect(values('改村莊基本資訊', '村莊名稱')).toHaveCount(0)
  await expect(values('新增村民', '村民').getByRole('cell')).toHaveText(['尚未建立', '測試05 · 5 號 · 合成小隊'])
  await expect(values('改村民資料', '座號').getByRole('cell')).toHaveText(['8 號', '5 號'])
  await expect(values('改村民資料', '頭像').getByRole('cell').last()).toHaveText('沒有頭像')
  await expect(values('改在學狀態', '在學狀態').getByRole('cell')).toHaveText(['在校', '已封存'])
  await expect(values('改自動免交規則', '自動免交規則').getByRole('cell')).toHaveText(['1 條', '尚未設定'])
  await expect(values('小隊分配', '1號 測試01').getByRole('cell')).toHaveText(['合成小隊', '待分配'])
  await expect(values('小隊分配', '2號 測試02').getByRole('cell')).toHaveText(['待分配', 'B 小隊'])
  await expect(values('新增小隊', '小隊').getByRole('cell')).toHaveText(['尚未建立', '合成小隊 · 組長 2號 測試02'])
  await expect(values('改小隊名稱與組長', '組長').getByRole('cell')).toHaveText(['2號 測試02', '沒有組長'])
  await expect(values('改公告', '顏色').getByRole('cell')).toHaveText(['淡藍', '薄荷'])
  await expect(values('改公告', '擺放角度').getByRole('cell')).toHaveText(['向左傾斜', '向右傾斜'])
  await expect(values('改公告', '狀態').getByRole('cell')).toHaveText(['已移除', '公告中'])
  await expect(values('移除公告', '狀態').getByRole('cell')).toHaveText(['公告中', '已移除'])
  for (const action of ['封存這個班', '取消封存', '調整座位表']) {
    await expect(details(actionRow(card, action))).toHaveCount(0)
  }
  await expect(root).not.toContainText(/合成私密關鍵字|合成私密類型|class_id|active|archived|enrolled|v2:|pale-blue|mint|1_1|obj_example|01000000-/)
  const equal = await expand(root, '合成同值批次')
  await expect(equal.getByRole('table', { name: '前後值' })).toHaveCount(1)
  await expect(equal.getByText('1 條（內容有改）')).toBeVisible()
  await expect(root).not.toContainText(/合成私密|合成另一關鍵字/)
})

test('公告前後只預覽第一行，展開後可讀原文並收起', async ({ page }) => {
  await enterClassroomHistory(page)
  const root = await openClassroomHistory(page)
  const card = await expand(root, '合成課堂批次')
  const edited = details(actionRow(card, '改公告'))
  const toggle = edited.getByText('查看完整內容', { exact: true })
  const before = edited.getByText(originalAnnouncement, { exact: true })
  const after = edited.getByText(announcement.text, { exact: true })
  await expect(edited.getByText(originalAnnouncement.split('\n')[0], { exact: true })).toBeVisible()
  await expect(edited.getByText(announcement.text.split('\n')[0], { exact: true })).toBeVisible()
  await expect(before).toBeHidden()
  await expect(after).toBeHidden()
  await toggle.click()
  await expect(before).toBeVisible()
  await expect(after).toBeVisible()
  await expect(after).toHaveCSS('white-space', 'pre-wrap')
  await toggle.click()
  await expect(after).toBeHidden()
  const removal = details(actionRow(card, '移除公告'))
  await removal.getByText('查看完整內容', { exact: true }).click()
  await expect(removal.getByText(removed.text, { exact: true })).toBeVisible()
  const creation = details(actionRow(card, '新增公告'))
  await expect(creation.getByText('尚未建立', { exact: true })).toBeVisible()
  await creation.getByText('查看完整內容', { exact: true }).click()
  await expect(creation.getByText(announcement.text, { exact: true })).toBeVisible()
})

test('班級逐筆列的對象及結果在整批撤銷後保留', async ({ page }) => {
  const edit = cases.find(record => record.type === 'announcement.save' && record.changes.some(change => 'before' in change))
  const points = member('points.adjust', [], { student: student(1), amount: 10, result: 'committed', can_undo: true })
  const { sent } = await enterClassroomHistory(page, { batches: [
    batch('合成課堂批次', cases), batch('合成混合批次', [points, edit]), batch('合成預設隊名', [
      member('group.save', [], { group: secondGroup }),
    ]),
  ] })
  const root = await openClassroomHistory(page)
  const only = await expand(root, '合成課堂批次')
  await expect(agentRows(only).getByText('可更正', { exact: true })).toHaveCount(cases.length)
  await expect(button(only, '撤銷這批')).toHaveCount(0)
  await expect(button(only, '撤銷這筆')).toHaveCount(0)
  await expect(actionRow(only, '小隊分配').getByText('2 人', { exact: true })).toBeVisible()
  await expect(actionRow(only, '新增小隊').getByText(group.name, { exact: true })).toBeVisible()
  const preview = actionRow(only, '改公告').getByText(announcement.text.split('\n')[0], { exact: true })
  await expect(preview).toHaveCSS('white-space', 'nowrap')
  await expect(preview).toHaveCSS('text-overflow', 'ellipsis')
  await expect(button(only, '前往更正：公告 ' + announcement.text.slice(0, 12) + '…')).toHaveCount(2)
  const named = await expand(root, '合成預設隊名')
  await expect(actionRow(named, '改小隊名稱與組長').getByText('B 小隊', { exact: true })).toBeVisible()
  const mixed = await expand(root, '合成混合批次')
  await button(mixed, '撤銷這批').click()
  await expect.poll(() => sent.at(-1)?.type).toBe('batch.undo')
  await expect(agentRows(mixed).filter({ hasText: '+10' }).getByText('已撤銷', { exact: true })).toBeVisible()
  await expect(actionRow(mixed, '改公告').getByText('可更正', { exact: true })).toBeVisible()
  await expect(actionRow(mixed, '改公告').getByRole('button', { name: /^前往更正：公告/ })).toBeVisible()
})
