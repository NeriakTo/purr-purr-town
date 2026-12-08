import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDialog, dialogStack } from '../app/dialog-stack.js'
import { TaskVoidForm } from '../task-overview/TaskLifecycle.jsx'
import {
  LastCheckinResultMenuContext, MORE_ITEMS, openCheckin, openEditTask, openLastCheckinResult, openProjection, openRecordCorrection, openVoidTask,
} from './today-entries.js'
import RecordCorrection from './RecordCorrection.jsx'

// 今日任務的視窗入口在關閉後還焦，不經功能代號，也沒有視窗鍵。
afterEach(() => {
  for (const entry of dialogStack.getStack()) closeDialog(entry.id)
})

const top = () => dialogStack.getStack().at(-1)
const card = { taskId: 't1', title: '數學習作 p.12' }

describe('今日任務的六個入口', () => {
  it('投影模式鈕：全螢幕，標題「投影模式」', () => {
    const opener = { id: 'projection' }
    openProjection(opener)
    expect(top()).toMatchObject({ title: '投影模式', variant: 'fullscreen', size: 'M',
      content: { type: expect.any(Function) }, key: 'today:projection', returnFocus: opener })
  })

  it('任務卡主體：把作業和焦點來源交給工作畫面的點收入口', () => {
    const opener = { id: 'body' }
    expect(openCheckin(card, opener, (task, trigger) => [task, trigger])).toEqual([card, opener])
    expect(top()).toBeUndefined()
  })

  it('「更多」的記訂正、作廢是 S 級，編輯是預設寬度；三項焦點都還給「更多」', () => {
    const opener = { id: 'more' }
    for (const [open, title, size] of [[openRecordCorrection, '標記要訂正', 'S'], [openEditTask, '編輯', 'M'], [openVoidTask, '作廢', 'S']]) {
      open(card, opener)
      expect(top()).toMatchObject({ title, size, key: null, returnFocus: opener,
        content: open === openRecordCorrection ? { type: RecordCorrection, props: { card } }
          : open === openVoidTask ? { type: TaskVoidForm, props: { card } } : { type: expect.any(Function), props: { card } },
      })
    }
  })

  it('順序與入口保留，只有可重開的任務卡才追加上次點收結果', () => {
    const opener = { id: 'more' }
    const reopen = (task, target) => [task, target]
    let items
    function read(value) {
      items = []
      renderToStaticMarkup(createElement(LastCheckinResultMenuContext.Provider, { value }, MORE_ITEMS.map(item => {
        items.push(item)
        return null
      })))
      return items.map(({ key, label }) => [key, label])
    }
    const base = [['correction', '標記要訂正'], ['edit', '編輯'], ['void', '作廢']]
    expect(read(null)).toEqual(base)
    expect(items.map(({ open }) => open)).toEqual([openRecordCorrection, openEditTask, openVoidTask])
    expect(read(reopen)).toEqual([...base, ['last-result', '上次點收結果']])
    expect(items.at(-1).open(card, opener)).toEqual([card, opener])
    expect(openLastCheckinResult(card, opener)).toBeUndefined()
    expect(top()).toBeUndefined()
    expect(Object.isFrozen(MORE_ITEMS)).toBe(true)
  })
})
