import { createElement } from 'react'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { UNDO_BLOCKED_CARDS, UNDO_BLOCKED_TEXT } from './undo-blocked-cards.js'
import UndoBlockedBody from './UndoBlockedBody.jsx'

// 開一張撤不了小框（巢狀確認小框），回傳視窗編號。這裡只畫，不讀資料、不判斷是哪一張、不建待送。
// card：八張的代號之一（UNDO_BLOCKED_CARDS 的 key）。subject、now：非空字串，標題下一行小字與「現在」那一列的值。
// who：「誰改的」那一列的值；null、空字串或不給時整列不畫。
// canRefund：存摺裡有沒有可退的有效交易，只對有「只退那筆扣分」的兩張有作用，false 時不畫那一條。
// onPath：(路的代號, { close }) => void，按下帶到別處的路時呼叫，小框不自己關。
// returnFocus：關掉後焦點回到哪個元件，沒給時是開啟當下有焦點的元件。
const CARDS = new Map(UNDO_BLOCKED_CARDS.map(item => [item.key, item]))

function requireText(value, label) {
  if (typeof value !== 'string' || !value) throw new TypeError(`${label}要是非空字串`)
}

export function openUndoBlocked({ card, subject, now, who = null, canRefund = true, hiddenPaths = [], onPath, returnFocus,
  paths: suppliedPaths, note } = {}) {
  const spec = CARDS.get(card)
  if (!spec) throw new TypeError(`沒有這一張撤不了小框：${String(card)}`)
  requireText(subject, '標題下一行小字')
  requireText(now, '「現在」那一列')
  if (who !== null && typeof who !== 'string') throw new TypeError('「誰改的」那一列要是字串或 null')
  if (typeof canRefund !== 'boolean') throw new TypeError('canRefund 要是 true 或 false')
  const paths = suppliedPaths ?? spec.paths.filter(path => (canRefund || !path.needsRefund) && !hiddenPaths.includes(path.pathKey))
  if (paths.some(path => !path.closesOnly) && typeof onPath !== 'function') {
    throw new TypeError(`撤不了小框 ${card} 有帶到別處的路，要給 onPath`)
  }
  return openNestedDialog({
    title: UNDO_BLOCKED_TEXT.title,
    returnFocus,
    content: ({ close }) => createElement(UndoBlockedBody, {
      subject, now, who: who || null, note: note ?? spec.note, paths, onPath, close,
    }),
  })
}
