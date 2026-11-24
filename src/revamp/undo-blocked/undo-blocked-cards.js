// 撤不了小框八張的固定字（純資料，不匯入畫面或樣式）。照線框 1-8 第 30 到 50 行逐字照抄，順序照線框。
// 每張：key 代號、note 說明句（沒有是 null）、paths 可以走的路。
// 每條路：pathKey 路的代號（交給呼叫端的 onPath）、text 路的字、button 按鈕字、
// closesOnly 按了只關小框（不呼叫 onPath）、needsRefund 存摺裡要有可退的有效交易才顯示。
// 線框每條路下面的「帶到：…」不是畫面文字，不放。每條路帶到哪裡由呼叫端決定。

const path = (pathKey, text, button, { closesOnly = false, needsRefund = false } = {}) =>
  Object.freeze({ pathKey, text, button, closesOnly, needsRefund })

const card = (key, note, paths) => Object.freeze({ key, note, paths: Object.freeze(paths) })

export const UNDO_BLOCKED_CARDS = Object.freeze([
  // 後來被別人改過，原本的動作是改繳交狀態
  card('status-changed', null, [
    path('change-status', '一、把狀態改成你想要的', '去改狀態'),
    path('refund-deduction', '二、只退那筆扣分', '去退扣分', { needsRefund: true }),
  ]),
  // 後來被別人改過，原本的動作是訂正
  card('correction-changed', null, [
    path('return-for-redo', '想回到要訂正：退回重訂', '退回重訂'),
    path('cancel-and-record-again', '或取消這一輪，再記一輪', '取消再記一輪'),
  ]),
  // 擋住它的是舊紀錄的扣分已經裁決
  card('legacy-resolved', '這筆舊紀錄的扣分已經裁決，請直接改狀態', [
    path('change-status', '直接改狀態', '去改狀態'),
  ]),
  // 另有一輪訂正還沒結束
  card('open-round', null, [
    path('view-rounds', '一、先處理那一輪（取消它，或復原建立它的動作），再復原一次', '看輪次'),
    path('keep-round', '二、不復原，直接用那一輪', '不復原', { closesOnly: true }),
  ]),
  // 要補回的扣分目前已經有一筆有效
  card('effect-active', null, [
    path('change-status', '一、把狀態改成你想要的', '去改狀態'),
    path('refund-deduction', '二、只退那筆扣分', '去退扣分', { needsRefund: true }),
  ]),
  // 那筆交易後來又被更正，還沒被退回
  card('tx-corrected', null, [
    path('correct-again', '在存摺再更正一次', '再更正一次'),
    path('leave-as-is', '不處理', '不處理', { closesOnly: true }),
  ]),
  // 那筆交易已經被退回
  card('tx-reversed', '已經退回的交易不能再更正', [
    path('record-adjustment', '另記一筆加扣分調整', '另記調整'),
    path('leave-as-is', '不處理', '不處理', { closesOnly: true }),
  ]),
  // 道具狀態已經變了
  card('item-changed', null, [
    path('undo-use', '先復原使用，再退貨', '去復原使用'),
    path('manual-add-back', '或手動加回點數', '手動加回'),
  ]),
])

// 八張共用的字。
export const UNDO_BLOCKED_TEXT = Object.freeze({
  title: '這一筆撤不了',
  now: '現在',
  who: '誰改的',
  paths: '可以走的路',
  close: '關掉',
})
