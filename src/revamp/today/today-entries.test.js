import { afterEach, describe, expect, it } from 'vitest'
import { closeDialog, dialogStack } from '../app/dialog-stack.js'
import {
  MORE_ITEMS, openCheckin, openEditTask, openLastCheckinResult, openProjection, openRecordCorrection, openVoidTask,
} from './today-entries.js'

// 今日任務的六個入口：都開只有標題與關閉鈕的共用視窗，關閉後焦點回到按的那一個；不經功能代號、沒有視窗鍵。
afterEach(() => {
  for (const entry of dialogStack.getStack()) closeDialog(entry.id)
})

const top = () => dialogStack.getStack().at(-1)
const card = { taskId: 't1', title: '數學習作 p.12' }

describe('今日任務的六個入口', () => {
  it('投影模式鈕：預設寬度，標題「投影模式」', () => {
    const opener = { id: 'projection' }
    openProjection(opener)
    expect(top()).toMatchObject({ title: '投影模式', size: 'M', content: null, key: null, returnFocus: opener })
  })

  it('任務卡主體：預設寬度，標題是那張卡的作業名', () => {
    const opener = { id: 'body' }
    openCheckin(card, opener)
    expect(top()).toMatchObject({ title: '數學習作 p.12', size: 'M', content: null, key: null, returnFocus: opener })
  })

  it('「更多」的四項：記訂正、作廢是 S 級，編輯、上次點收結果是預設寬度；焦點都還給「更多」', () => {
    const opener = { id: 'more' }
    for (const [open, title, size] of [[openRecordCorrection, '記訂正', 'S'], [openEditTask, '編輯', 'M'], [openVoidTask, '作廢', 'S'], [openLastCheckinResult, '上次點收結果', 'M']]) {
      open(card, opener)
      expect(top()).toMatchObject({ title, size, content: null, key: null, returnFocus: opener })
    }
  })

  it('「更多」選單的項目依序是記訂正、編輯、作廢、上次點收結果，各開對應的入口', () => {
    expect(MORE_ITEMS.map(item => item.label)).toEqual(['記訂正', '編輯', '作廢', '上次點收結果'])
    expect(MORE_ITEMS.map(item => item.open)).toEqual([openRecordCorrection, openEditTask, openVoidTask, openLastCheckinResult])
    expect(new Set(MORE_ITEMS.map(item => item.key)).size).toBe(4)
    expect(Object.isFrozen(MORE_ITEMS)).toBe(true)
  })
})
