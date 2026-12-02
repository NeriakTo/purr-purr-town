import { openDialog } from '../app/dialog-stack.js'
import { openConfirmation } from '../confirmation/open-confirmation.js'
import { openVillagerPassport } from '../passport/open-passport.js'

// 村民卡：L 級，標題「N號 姓名」。
export function openPassport(card, opener) {
  return openVillagerPassport(card, opener)
}

// 標題列的「待確認」：M 級。
export function openToConfirm(opener) {
  return openConfirmation(opener)
}

// 待分配區末端的「新增村民」：共用視窗預設寬度。
export function openAddVillager(opener) {
  return openDialog({ title: '新增村民', returnFocus: opener })
}
