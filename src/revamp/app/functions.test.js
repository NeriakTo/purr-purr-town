import { describe, expect, it, vi } from 'vitest'
import { PAGES } from './app-store.js'
import { createFunctionOpener, FUNCTIONS } from './functions.js'

// 九個功能的名稱與順序照線框圖 1-共用.js 的 WF.FUNCS（已統一的叫法）。
const NINE = ['任務總覽', '村莊歷史', '橘喵商店', '財富榜', '課堂法寶', '座位表', '小隊管理', '評語助手', '村莊設定']

function fakeDeps() {
  return { openDialog: vi.fn(() => 'dialog-1'), navigateTo: vi.fn(), leaveClass: vi.fn() }
}

describe('功能代號表', () => {
  it('九個功能加「進入小鎮」「返回列表」，代號不重複', () => {
    expect(FUNCTIONS.map(item => item.name)).toEqual([...NINE, '進入小鎮', '返回列表'])
    expect(new Set(FUNCTIONS.map(item => item.code)).size).toBe(FUNCTIONS.length)
    for (const item of FUNCTIONS) expect(item.code).toMatch(/^[a-z][a-z-]*$/)
    expect(Object.isFrozen(FUNCTIONS)).toBe(true)
  })

  it('九個功能依代號開啟標題等於功能名稱的共用視窗，歸還對象照呼叫端指定', () => {
    const deps = fakeDeps()
    const openFunction = createFunctionOpener(deps)
    const opener = { focus: vi.fn() }
    for (const item of FUNCTIONS.slice(0, 9)) {
      expect(openFunction(item.code, { returnFocus: opener })).toBe('dialog-1')
      expect(deps.openDialog).toHaveBeenLastCalledWith(expect.objectContaining({
        title: item.name, key: `function:${item.code}`, returnFocus: opener,
      }))
    }
    expect(deps.openDialog).toHaveBeenCalledTimes(9)
    expect(deps.navigateTo).not.toHaveBeenCalled()
  })

  it('「進入小鎮」切到工作畫面，「返回列表」離開目前班級', () => {
    const deps = fakeDeps()
    const openFunction = createFunctionOpener(deps)
    const enter = FUNCTIONS.find(item => item.name === '進入小鎮')
    const back = FUNCTIONS.find(item => item.name === '返回列表')
    expect(openFunction(enter.code)).toBeNull()
    expect(deps.navigateTo).toHaveBeenCalledWith(PAGES.work)
    expect(openFunction(back.code)).toBeNull()
    expect(deps.leaveClass).toHaveBeenCalledTimes(1)
    expect(deps.openDialog).not.toHaveBeenCalled()
  })

  it('沒有這個代號時丟錯', () => {
    expect(() => createFunctionOpener(fakeDeps())('restore-village')).toThrow(TypeError)
  })
})
