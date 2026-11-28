import { appStore, PAGES } from './app-store.js'
import { openDialog } from './dialog-stack.js'

// 功能代號表：九個功能加「進入小鎮」「返回列表」。島上、清單、廣場、頁首四處的入口都呼叫 openFunction(代號)，
// 入口一律接到同一個目的地。九個功能現在開的都是只有標題與關閉鈕的共用視窗，內容由各功能的包接上。
// 名稱照線框圖 1-共用.js 的 WF.FUNCS（已統一的叫法）。
export const FUNCTIONS = Object.freeze([
  { code: 'tasks', name: '任務總覽', kind: 'dialog', size: 'L' },
  { code: 'history', name: '村莊歷史', kind: 'dialog', size: 'L' },
  { code: 'shop', name: '橘喵商店', kind: 'dialog', size: 'L' },
  { code: 'wealth', name: '財富榜', kind: 'dialog', size: 'L' },
  { code: 'tools', name: '課堂法寶', kind: 'dialog', size: 'M' },
  { code: 'seating', name: '座位表', kind: 'dialog', size: 'L' },
  { code: 'squads', name: '小隊管理', kind: 'dialog', size: 'L' },
  { code: 'comments', name: '評語助手', kind: 'dialog', size: 'L' },
  { code: 'settings', name: '村莊設定', kind: 'dialog', size: 'L' },
  { code: 'enter-town', name: '進入小鎮', kind: 'navigate' },
  { code: 'back-to-list', name: '返回列表', kind: 'leave-class' },
].map(item => Object.freeze(item)))

const BY_CODE = new Map(FUNCTIONS.map(item => [item.code, item]))

export function findFunction(code) {
  return BY_CODE.get(code) ?? null
}

// 回傳開出來的視窗編號；切換頁面與離開班級回 null。returnFocus 不給時，是呼叫當下有焦點的元件。
export function createFunctionOpener({ openDialog: open, navigateTo, leaveClass }) {
  return function openFunction(code, { returnFocus } = {}) {
    const item = findFunction(code)
    if (!item) throw new TypeError(`沒有這個功能代號：${code}`)
    if (item.kind === 'navigate') {
      navigateTo(PAGES.work)
      return null
    }
    if (item.kind === 'leave-class') {
      leaveClass()
      return null
    }
    return open({ title: item.name, size: item.size, key: `function:${item.code}`, returnFocus })
  }
}

// 「返回列表」先清掉目前班級；班級列表畫面由登入選班那一包接。
export const openFunction = createFunctionOpener({
  openDialog,
  navigateTo: page => appStore.navigateTo(page),
  leaveClass: () => appStore.setCurrentClass(null),
})
