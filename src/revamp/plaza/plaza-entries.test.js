import { afterEach, describe, expect, it } from 'vitest'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack } from '../app/dialog-stack.js'
import { openAddVillager, openPassport } from './plaza-entries.js'

// 村民廣場的既有入口：關閉後焦點回到按的那一個。
afterEach(() => {
  appStore.setCurrentClass(null)
  for (const entry of dialogStack.getStack()) closeDialog(entry.id)
})

const top = () => dialogStack.getStack().at(-1)

describe('村民廣場的既有入口', () => {
  it('村民卡：L 級，標題「N號 姓名」', () => {
    const opener = { id: 'card' }
    openPassport({ studentId: 'student-test', title: '1號 測試01' }, opener)
    expect(top()).toMatchObject({ title: '1號 測試01', size: 'L', content: expect.any(Object), key: expect.stringContaining('student-test'), returnFocus: opener })
    expect(top().content.props.children.props.studentId).toBe('student-test')
  })

  it('作業中的村民卡將原作業帶入護照，並保留還焦來源', () => {
    const opener = { id: 'card' }
    openPassport({ studentId: 'student-test', title: '1號 測試01', taskId: 'task-test' }, opener)
    expect(top()).toMatchObject({ title: '1號 測試01', size: 'L', returnFocus: opener })
    expect(top().content.props.children.props).toMatchObject({ studentId: 'student-test', taskId: 'task-test' })
  })

  it('「新增村民」：共用視窗預設寬度，標題「新增村民」', () => {
    const opener = { id: 'add' }
    openAddVillager(opener)
    expect(top()).toMatchObject({ title: '新增村民', size: 'M', key: null, returnFocus: opener })
    expect(top().content).toBeTruthy()
  })
})
