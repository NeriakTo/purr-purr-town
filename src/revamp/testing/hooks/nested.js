import { createElement, Fragment } from 'react'
import { NestedActions, NestedButton } from '../../nested/NestedActions.jsx'
import { openNestedDialog } from '../../nested/nested-dialog.js'
import { openUndoBlocked } from '../../undo-blocked/open-undo-blocked.js'

// 測試入口：開巢狀確認小框的測試樣本，與用線框 1-8 的假資料開八張撤不了小框。
// 測試樣本的字與八張的假資料只在這裡，產品程式不為測試加任何東西。
// 按過的按鈕記在 pressedPaths()：撤不了小框帶到別處的路記路的代號，測試樣本的「測試確定」記成 sample-confirm；
// clearPressed() 清空。returnFocus 給 CSS 選擇器字串，這裡自己找元件；找不到就丟錯。
export const name = 'nested'

const h = createElement

// 線框 1-8 第 35 到 50 行的小字、現在、誰改的（假名照線框）。
const UNDO_BLOCKED_SAMPLES = Object.freeze({
  'status-changed': { subject: '測試09｜數學習作 p.12｜原本記缺交', now: '補交', who: '另一台裝置，11/15 10:42' },
  'correction-changed': { subject: '測試07｜國語習作 p.8 的訂正｜想復原「已交回」', now: '這一輪是已交回，期限被改成 11/20', who: '你自己，11/15 10:30 改期限' },
  'legacy-resolved': { subject: '測試15｜國語習作 10/30｜原本記缺交', now: '遲交（舊紀錄，扣分已裁決）', who: '你自己，11/14 16:20' },
  'open-round': { subject: '測試12｜數學習作 p.10｜想復原「取消訂正」', now: '另有一輪要訂正（11/15 建立）', who: '你自己，11/15 09:50' },
  'effect-active': { subject: '測試21｜數學習作 p.12｜原本記缺交', now: '缺交，扣分已經有一筆有效', who: '另一台裝置，11/15 10:12' },
  'tx-corrected': { subject: '測試04｜加分：整潔｜想復原', now: '那筆交易後來更正成 5 點', who: '你自己，11/15 11:02' },
  'tx-reversed': { subject: '測試04｜加分：整潔｜想復原', now: '那筆交易已經退回（系統寫了一筆 0 點的退回）', who: '你自己，11/15 11:05' },
  'item-changed': { subject: '測試18｜購買：鉛筆一支｜想退貨', now: '道具已經用掉', who: '你自己，11/15 10:55' },
})

function findTarget(selector) {
  if (selector === undefined || selector === null) return selector
  if (typeof selector !== 'string') throw new TypeError('returnFocus 要給選擇器字串')
  const element = document.querySelector(selector)
  if (!element) throw new Error(`找不到要還焦點的元件：${selector}`)
  return element
}

function SampleBody({ close, primaryDisabled, record }) {
  const confirm = () => {
    record('sample-confirm')
    close()
  }
  return h(Fragment, null,
    h('p', { style: { margin: 0 } }, '測試內文'),
    h(NestedActions, null,
      h(NestedButton, { onClick: close }, '測試取消'),
      h(NestedButton, { primary: true, disabled: primaryDisabled, onClick: confirm }, '測試確定'),
    ),
  )
}

export function create() {
  const pressed = []
  const record = key => {
    pressed.push(key)
  }

  // 測試用的巢狀小框：標題、內文、底部兩顆鈕（「測試取消」關小框；「測試確定」是主要按鈕，可停用，按了記錄後關小框）。
  function openSample({ primaryDisabled = false, returnFocus } = {}) {
    return openNestedDialog({
      title: '測試小框',
      returnFocus: findTarget(returnFocus),
      content: ({ close }) => h(SampleBody, { close, primaryDisabled, record }),
    })
  }

  // 用線框的假資料開那一張。overrides 可改 who（給 null 就不畫那一列）、canRefund、returnFocus（選擇器字串）。
  // 帶到別處的路按下去時記下路的代號，然後關小框。
  function openUndoBlockedSample(card, overrides = {}) {
    // 不認得的代號不補假資料，交給 openUndoBlocked 丟錯。
    const sample = Object.hasOwn(UNDO_BLOCKED_SAMPLES, card) ? UNDO_BLOCKED_SAMPLES[card] : {}
    return openUndoBlocked({
      card,
      subject: sample.subject,
      now: sample.now,
      who: Object.hasOwn(overrides, 'who') ? overrides.who : sample.who,
      canRefund: overrides.canRefund ?? true,
      returnFocus: findTarget(overrides.returnFocus),
      onPath: (pathKey, { close }) => {
        record(pathKey)
        close()
      },
    })
  }

  return Object.freeze({
    openSample,
    openUndoBlocked: openUndoBlockedSample,
    pressedPaths: () => [...pressed],
    clearPressed: () => {
      pressed.length = 0
    },
  })
}
