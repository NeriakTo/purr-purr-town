import backToListWide from './icons/back-to-list-wide.png?no-inline'
import backToListWide2x from './icons/back-to-list-wide@2x.png?no-inline'
import mapButton from './icons/map.png?no-inline'
import mapButton2x from './icons/map@2x.png?no-inline'
import studentCheckin from './icons/student-checkin.png?no-inline'
import studentCheckin2x from './icons/student-checkin@2x.png?no-inline'

// 工作畫面頁首另外用到的三組立體小圖：設計稿的檔原樣複製，1 倍與 2 倍各一張。
// 九個功能的圖用 map/map-icons.js 的 FUNCTION_ICONS（ui/icons/ 既有的檔），不在這裡另外複製。
// 匯入時加 ?no-inline：小於建置預設門檻的圖也照樣輸出成檔案，像素比 2 的螢幕才看得出載的是 2 倍那一張，
// 圖片請求也才攔得下來（圖載不到時的樣子要驗）。
const icon = (src, src2x, width, height) => Object.freeze({ src, src2x, width, height })

// 白卡最左的地圖鈕（30×24）。
export const MAP_BUTTON_ICON = icon(mapButton, mapButton2x, 30, 24)
// 頁首的學生點收與返回列表（36×26，和九個功能同一種大小；地圖頁頂列的返回列表是另一張 18×20 的圖）。
export const STUDENT_CHECKIN_ICON = icon(studentCheckin, studentCheckin2x, 36, 26)
export const BACK_TO_LIST_LARGE_ICON = icon(backToListWide, backToListWide2x, 36, 26)
