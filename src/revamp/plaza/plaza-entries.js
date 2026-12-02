import { openDialog } from '../app/dialog-stack.js'
import { openVillagerPassport } from '../passport/open-passport.js'

// 村民卡：L 級，標題「N號 姓名」。
export function openPassport(card, opener) {
  return openVillagerPassport(card, opener, { taskId: card.taskId })
}

// 待分配區末端的「新增村民」：共用視窗預設寬度。
export function openAddVillager(opener) {
  return openDialog({ title: '新增村民', returnFocus: opener })
}
