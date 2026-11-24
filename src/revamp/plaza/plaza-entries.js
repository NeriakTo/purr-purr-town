import { openDialog } from '../app/dialog-stack.js'

// 村民廣場的三個入口。現在都開只有標題與關閉鈕的共用視窗（不經功能代號、沒有視窗鍵），關閉後焦點回到按的那一個。
// 之後各包換成真的內容時，只改這裡對應的那一個函式：
//   村民卡 → 護照那一包；「待確認」→ 待確認視窗那一包；「新增村民」→ 之後指定的那一包。

// 村民卡：L 級，標題「N號 姓名」。
export function openPassport(card, opener) {
  return openDialog({ title: card.title, size: 'L', returnFocus: opener })
}

// 標題列的「待確認」：M 級。
export function openToConfirm(opener) {
  return openDialog({ title: '待確認', size: 'M', returnFocus: opener })
}

// 待分配區末端的「新增村民」：共用視窗預設寬度。
export function openAddVillager(opener) {
  return openDialog({ title: '新增村民', returnFocus: opener })
}
