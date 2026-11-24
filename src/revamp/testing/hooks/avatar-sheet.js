import { createElement } from 'react'
import { openDialog } from '../../app/dialog-stack.js'

// 測試入口：用共用視窗開頭像總表（只有測試建置才有），給截圖與「40 見方認不認得出來」的自查用。
// 總表內容在 testing/avatar-sheet/，開的時候才載入；開頁、進班、切換頁面都不會載入任何頭像圖。
export const name = 'avatarSheet'

async function open() {
  const { default: AvatarSheet } = await import('../avatar-sheet/AvatarSheet.jsx')
  return openDialog({ title: '頭像總表', size: 'L', content: createElement(AvatarSheet) })
}

export function create() {
  return Object.freeze({ open })
}
