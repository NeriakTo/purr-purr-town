import { createElement, Fragment } from 'react'
import { appStore } from '../../app/app-store.js'
import { openDialog } from '../../app/dialog-stack.js'
import { openFunction } from '../../app/function-entry.js'
import { readCurrentSyncSummary } from '../../app/current-sync-summary.js'
import { getSyncRuntime } from '../../app/sync-runtime-browser.js'
import { deleteLocalLogin, listOperations } from '../../storage/queue-storage.js'
import { DEMO_SCOPE } from '../demo/demo-class.js'

// 測試入口：切換頁面、設定同步摘要的注入值、依功能代號開啟、開只供測試的視窗。
// 測試視窗的內容只在這裡，產品的視窗不為測試加任何控制項。
export const name = 'shell'

const h = createElement

function SecondLayerBody() {
  return h('p', null, h('button', { type: 'button', className: 'ppt-button' }, '第二層按鈕'))
}

function openSecondLayer(event) {
  openDialog({ title: '測試第二層', size: 'S', content: h(SecondLayerBody), returnFocus: event.currentTarget })
}

function TestDialogBody({ icon }) {
  return h(Fragment, null,
    h('p', null, h('label', null, '測試輸入框 ', h('input', { type: 'text', name: 'probe', style: { minHeight: 44, fontSize: 15 } }))),
    h('p', null,
      h('button', { type: 'button', className: 'ppt-button' }, '測試按鈕一'),
      ' ',
      h('button', { type: 'button', className: 'ppt-button' }, '測試按鈕二'),
      ' ',
      h('button', { type: 'button', className: 'ppt-button', onClick: openSecondLayer }, '開第二層'),
    ),
    icon,
  )
}

// iconSrc 有給時，視窗裡多放一個共用小圖示加文字（驗圖載不到時的樣子）。圖示元件用到才載入。
async function openTestDialog({ iconSrc } = {}) {
  let icon = null
  if (iconSrc) {
    const { default: Icon } = await import('../../ui/Icon.jsx')
    icon = h('p', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
      h(Icon, { src: iconSrc, size: 24 }), h('span', null, '測試圖示文字'))
  }
  return openDialog({ title: '測試視窗', size: 'M', content: h(TestDialogBody, { icon }) })
}

export function create() {
  return Object.freeze({
    navigate: page => appStore.navigateTo(page),
    page: () => appStore.getCurrentPage(),
    setSyncInputs: patch => appStore.setSyncInputs(patch),
    openFunction: code => openFunction(code),
    openEmptyTestDialog: () => openDialog({ title: '測試空視窗', size: 'M' }),
    openTestDialog,
    classReadState() {
      const scope = appStore.getCurrentClass()
      return scope ? getSyncRuntime()?.getReadState(scope) : null
    },
    async snapshot() {
      const { db, scope, syncInputs } = appStore.getState()
      if (!scope) throw new Error('請先進入班級')
      const [records, summary] = await Promise.all([
        listOperations(db, scope),
        readCurrentSyncSummary(db, scope, { now: Date.now(), ...syncInputs }),
      ])
      return { records, summary }
    },
    switchClass: () => appStore.setCurrentClass({ ...DEMO_SCOPE, classId: 'demo-other-class' }),
    async signOut() {
      await deleteLocalLogin(await appStore.whenDatabaseReady())
      appStore.notifyDataChanged()
    },
  })
}
