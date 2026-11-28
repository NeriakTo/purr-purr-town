import { createElement } from 'react'
import { closeDialog, openDialog } from '../app/dialog-stack.js'

// 巢狀確認小框：疊在工作畫面或別的視窗上面的小框（寬最多 384，有標題、內容、底部按鈕列，沒有頂端的關閉鈕）。
// 遮罩、疊層、Esc 只關最上層、背景停用、焦點歸還都走共用視窗（app/dialog-stack.js 帶 variant 'compact'，
// 畫法在 ui/DialogLayer.jsx，外觀在 ui/ui.css 的 .ppt-dialog--compact）。底部按鈕列與按鈕在 NestedActions.jsx。
// 之後各包只呼叫這個資料夾，不改它。

// content 在這個元件裡呼叫，所以呼叫端要有自己的狀態（例如先選一種才能按主要按鈕）時，在 content 裡回傳自己的元件。
function NestedContent({ render, close }) {
  return render({ close })
}

// 開一個巢狀確認小框，回傳視窗編號。
// title：非空字串。content：({ close }) => React 內容，close 只關這一個小框。
// returnFocus：關掉後焦點回到哪個元件，沒給時是開啟當下有焦點的元件（同 openDialog）。closeOnEsc：預設 true。
export function openNestedDialog({ title, content, returnFocus, closeOnEsc = true } = {}) {
  if (typeof content !== 'function') throw new TypeError('小框的內容要是函式：({ close }) => 內容')
  const opened = { id: null }
  const close = () => {
    if (opened.id !== null) closeDialog(opened.id)
  }
  opened.id = openDialog({
    title,
    variant: 'compact',
    closeOnEsc,
    returnFocus,
    content: createElement(NestedContent, { render: content, close }),
  })
  return opened.id
}
