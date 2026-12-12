import { commentDialog } from '../comments/comment-dialog.js'
import { appStore, PAGES } from './app-store.js'
import { createElement } from 'react'
import { dialogStack, openDialog } from './dialog-stack.js'
import { PinSettings } from '../pin/PinDialogs.jsx'
import { ConnectedVillageSettings } from '../settings/VillageSettings.jsx'
import { ensurePinUnlocked } from '../pin/ensure-pin.js'
import { pinGate } from '../pin/pin-gate.js'
import { sameLogin } from '../session/login-identity.js'
import Icon from '../ui/Icon.jsx'
import { FUNCTION_ICONS } from '../map/map-icons.js'

// 功能代號表：九個功能加「進入小鎮」「返回列表」。島上、清單、廣場、頁首四處的入口都呼叫 openFunction(代號)，
// 入口一律接到同一個目的地。九個功能現在開的都是只有標題與關閉鈕的共用視窗，內容由各功能的包接上。
// 名稱照線框圖 1-共用.js 的 WF.FUNCS（已統一的叫法）。
export const FUNCTIONS = Object.freeze([
  { code: 'tasks', name: '任務總覽', kind: 'dialog', size: 'M' },
  { code: 'history', name: '村莊歷史', kind: 'dialog', size: 'M' },
  { code: 'shop', name: '橘喵商店', kind: 'dialog', size: 'L' },
  { code: 'wealth', name: '財富榜', kind: 'dialog', size: 'L' },
  { code: 'tools', name: '課堂法寶', kind: 'dialog', size: 'M' },
  { code: 'seating', name: '座位表', kind: 'dialog', size: 'L' },
  { code: 'squads', name: '小隊管理', kind: 'dialog', size: 'L' },
  { code: 'comments', name: '評語助手', kind: 'dialog', size: 'M' },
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

const defaultOpen = createFunctionOpener({
  openDialog,
  navigateTo: page => appStore.navigateTo(page),
  leaveClass() {
    appStore.setCurrentClass(null)
  },
})

export const PIN_PROTECTED_FUNCTIONS = new Set(['settings', 'comments'])

export function openFunction(code, options) {
  if (!PIN_PROTECTED_FUNCTIONS.has(code)) return defaultOpen(code, options)
  const { db, scope, login } = appStore.getState()
  if (!scope) return null
  const { name, size } = findFunction(code)
  const request = { db, scope: { ...scope, login, teacherName: login?.teacherName }, reason: name, returnFocus: options?.returnFocus }
  const open = () => {
    const current = appStore.getState()
    if (current.scope !== scope || !sameLogin(current.login, login)) return null
    const key = 'function:' + code
    const existing = dialogStack.getStack().find(entry => entry.key === key)
    if (existing) return existing.id
    const id = openDialog({
      title: name, size, key, returnFocus: options?.returnFocus,
      ...(code === 'settings' ? {
        look: true, closeLabel: '關閉視窗', backLabel: options?.backLabel,
        titleIcon: createElement('span', { className: 'ppt-settings__dialog-icon' },
          createElement(Icon, { ...FUNCTION_ICONS.settings, width: 30, height: 22 })),
        content: createElement(ConnectedVillageSettings, {
          db, scope, activeScope: scope, parent: () => id, initialTab: options?.tab,
          productId: options?.productId, originalText: options?.originalText, classField: options?.classField,
          destination: options?.destination,
          pin: createElement(PinSettings, { db, scope: request.scope, parent: () => id }),
        }),
      } : {
        backLabel: options?.backLabel,
        ...commentDialog({ db, scope, parent: () => id, destination: options?.destination }),
      }),
    })
    const onLock = pinGate.subscribeLocked(accountId => {
      if (scope.accountId === accountId) dialogStack.closeTree(id)
    })
    const stop = dialogStack.subscribe(() => {
      if (dialogStack.getStack().some(entry => entry.id === id)) return
      onLock()
      stop()
    })
    return id
  }
  return ensurePinUnlocked(request).then(allowed => allowed ? open() : null)
}
