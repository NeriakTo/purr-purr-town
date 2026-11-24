import { openDialog } from '../app/dialog-stack.js'

// 今日任務的六個入口。現在都開只有標題與關閉鈕的共用視窗（不經功能代號、沒有視窗鍵），
// 關閉後焦點回到按的那一個（「更多」裡的四項回到「更多」）。之後各包換成真的內容時，只改這裡對應的那一個函式：
//   投影模式鈕 → 投影模式那一包；任務卡主體 → 點收那一包；記訂正 → 訂正那一包；
//   編輯、作廢 → 接線那一輪（作廢確認用巢狀小框）；上次點收結果 → 點收結果那一包。
// card 是 today-model.js 的 buildTodayTasks 算出來的卡；opener 是按的那一個元件。

// 標題列的投影模式鈕：共用視窗預設寬度。
export function openProjection(opener) {
  return openDialog({ title: '投影模式', returnFocus: opener })
}

// 任務卡主體：共用視窗預設寬度，標題是那張卡的作業名。
export function openCheckin(card, opener) {
  return openDialog({ title: card.title, returnFocus: opener })
}

// 「更多」的記訂正：S 級（之後是巢狀小框）。
export function openRecordCorrection(card, opener) {
  return openDialog({ title: '記訂正', size: 'S', returnFocus: opener })
}

// 「更多」的編輯：共用視窗預設寬度。
export function openEditTask(card, opener) {
  return openDialog({ title: '編輯', returnFocus: opener })
}

// 「更多」的作廢：S 級（之後是巢狀小框）。
export function openVoidTask(card, opener) {
  return openDialog({ title: '作廢', size: 'S', returnFocus: opener })
}

// 「更多」的上次點收結果：共用視窗預設寬度。
export function openLastCheckinResult(card, opener) {
  return openDialog({ title: '上次點收結果', returnFocus: opener })
}

// 「更多」選單的項目，照這個順序排。要加項目就在這裡加一列（名稱、字、開什麼）。
const item = (key, label, open) => Object.freeze({ key, label, open })

export const MORE_ITEMS = Object.freeze([
  item('correction', '記訂正', openRecordCorrection),
  item('edit', '編輯', openEditTask),
  item('void', '作廢', openVoidTask),
  item('last-result', '上次點收結果', openLastCheckinResult),
])
