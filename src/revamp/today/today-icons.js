import projection from './icons/projection.png?no-inline'
import projection2x from './icons/projection@2x.png?no-inline'
import todayTasks from './icons/today-tasks.png?no-inline'
import todayTasks2x from './icons/today-tasks@2x.png?no-inline'

// 今日任務用到的兩組立體小圖：設計稿的檔原樣複製，1 倍與 2 倍各一張。
// 匯入時加 ?no-inline：小於建置預設門檻的圖也照樣輸出成檔案，像素比 2 的螢幕才載 2 倍那一張，圖片請求也攔得下來。
const icon = (src, src2x, size) => Object.freeze({ src, src2x, size })

// 標題列「今日任務」左邊（20×20）。
export const TODAY_ICON = icon(todayTasks, todayTasks2x, 20)
// 標題列右邊的投影模式鈕（20×20）。
export const PROJECTION_ICON = icon(projection, projection2x, 20)
