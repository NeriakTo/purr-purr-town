import { openDialog } from './dialog-stack.js'

// 「連線與待送」視窗：這一包只有標題與關閉鈕，內容由連線與待送面板那一包接。
// 頁首同步指示與橫幅的「查看」都開這一個；已經開著時不重複開。
export const CONNECTION_DIALOG_TITLE = '連線與待送'

export function openConnectionDialog({ returnFocus } = {}) {
  return openDialog({ title: CONNECTION_DIALOG_TITLE, size: 'M', key: 'connection', returnFocus })
}
