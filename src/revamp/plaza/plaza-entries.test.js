import { afterEach, describe, expect, it } from 'vitest'
import { closeDialog, dialogStack } from '../app/dialog-stack.js'
import { openAddVillager, openPassport, openToConfirm } from './plaza-entries.js'

// 村民廣場的三個入口：關閉後焦點回到按的那一個。
afterEach(() => {
  for (const entry of dialogStack.getStack()) closeDialog(entry.id)
})

const top = () => dialogStack.getStack().at(-1)

describe('村民廣場的三個入口', () => {
  it('村民卡：L 級，標題「N號 姓名」', () => {
    const opener = { id: 'card' }
    openPassport({ studentId: 'student-test', title: '1號 測試01' }, opener)
    expect(top()).toMatchObject({ title: '1號 測試01', size: 'L', content: expect.any(Object), key: expect.stringContaining('student-test'), returnFocus: opener })
    expect(top().content.props.children.props.studentId).toBe('student-test')
  })

  it('「待確認」：M 級，標題「待確認」', () => {
    const opener = { id: 'tile' }
    openToConfirm(opener)
    expect(top()).toMatchObject({ title: '待確認', size: 'M', content: null, key: null, returnFocus: opener })
  })

  it('「新增村民」：共用視窗預設寬度，標題「新增村民」', () => {
    const opener = { id: 'add' }
    openAddVillager(opener)
    expect(top()).toMatchObject({ title: '新增村民', size: 'M', content: null, key: null, returnFocus: opener })
  })
})
