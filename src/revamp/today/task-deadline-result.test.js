import { expect, it } from 'vitest'
import * as todayModel from './today-model.js'

it('改期限結果依目前檢視日決定是否提供跳轉，只有今天顯示今天的提示', () => {
  const dueOn = '2026-12-04'
  expect(todayModel.taskDeadlineResult(dueOn, dueOn, '2026-12-02')).toBeNull()
  expect(todayModel.taskDeadlineResult(dueOn, '2026-12-02', '2026-12-02')).toEqual({
    dueOn, jumpLabel: '跳到 12/4', deadline: '截止 12/4，今天的任務裡看不到',
  })
  expect(todayModel.taskDeadlineResult(dueOn, '2026-12-03', '2026-12-02')).toEqual({
    dueOn, jumpLabel: '跳到 12/4', deadline: '截止 12/4',
  })
})
