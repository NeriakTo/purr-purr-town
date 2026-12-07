import { expect, test } from 'vitest'
import { actionLabel } from './agent-history-model.js'

test.each([
  ['class.update_info', [{ field: 'alias', before: '合成別名', after: '' }], '改村莊基本資訊'],
  ['class.set_status', [{ field: 'status', before: 'active', after: 'archived' }], '封存這個班'],
  ['class.set_status', [{ field: 'status', before: 'archived', after: 'active' }], '取消封存'],
  ['student.add', [{ field: 'name', after: '測試01' }], '新增村民'],
  ['student.update_profile', [{ field: 'name', before: '測試01', after: '測試02' }], '改村民資料'],
  ['student.set_enrollment', [{ field: 'enrollment_status', before: 'enrolled', after: 'transferred' }], '改在學狀態'],
  ['student.set_exempt_rules', [{ field: 'exempt_rules', before: [{ keyword: '合成', taskType: '合成' }], after: [] }],
    '改自動免交規則'],
  ['group.assign_students', [{ field: 'group', before: null, after: { key: 'a', name: '合成小隊' } }], '小隊分配'],
  ['group.save', [{ field: 'name', after: '合成小隊' }], '新增小隊'],
  ['group.save', [{ field: 'leader', before: null, after: { id: '合成編號', seat: 1, name: '測試01' } }],
    '改小隊名稱與組長'],
  ['announcement.save', [{ field: 'text', after: '合成公告' }], '新增公告'],
  ['announcement.save', [{ field: 'text', before: '合成原公告', after: '合成公告' }], '改公告'],
  ['group.save', [], '改小隊名稱與組長'],
  ['announcement.save', [], '改公告'],
  ['announcement.remove', [{ field: 'removed', before: false, after: true }], '移除公告'],
  ['seating.save', [{ field: 'seat', before: '1_1', after: null }], '調整座位表'],
])('%s 依前後值顯示產品動作', (type, changes, label) => {
  expect(actionLabel({ type, changes, result: 'correctable', can_undo: false })).toBe(label)
})
