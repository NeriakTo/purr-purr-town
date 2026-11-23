import { createElement, Fragment } from 'react'
import { appStore } from '../../app/app-store.js'
import { openDialog } from '../../app/dialog-stack.js'

// 測試入口：切換頁面、設定同步摘要的注入值、開只供測試的視窗。
// 測試視窗的內容只在這裡，產品的視窗不為測試加任何控制項。
export const name = 'shell'

const h = createElement

function SecondLayerBody() {
  return h('p', null, h('button', { type: 'button', className: 'ppt-button' }, '第二層按鈕'))
}

function openSecondLayer(event) {
  openDialog({ title: '測試第二層', size: 'S', content: h(SecondLayerBody), returnFocus: event.currentTarget })
}

function TestDialogBody() {
  return h(Fragment, null,
    h('p', null, h('label', null, '測試輸入框 ', h('input', { type: 'text', name: 'probe', style: { minHeight: 44, fontSize: 15 } }))),
    h('p', null,
      h('button', { type: 'button', className: 'ppt-button' }, '測試按鈕一'),
      ' ',
      h('button', { type: 'button', className: 'ppt-button' }, '測試按鈕二'),
      ' ',
      h('button', { type: 'button', className: 'ppt-button', onClick: openSecondLayer }, '開第二層'),
    ),
  )
}

function openTestDialog() {
  return openDialog({ title: '測試視窗', size: 'M', content: h(TestDialogBody) })
}

export function create() {
  return Object.freeze({
    navigate: page => appStore.navigateTo(page),
    page: () => appStore.getCurrentPage(),
    setSyncInputs: patch => appStore.setSyncInputs(patch),
    openTestDialog,
  })
}
