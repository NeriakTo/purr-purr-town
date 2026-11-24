import backToList from '../ui/icons/back-to-list.png?no-inline'
import backToList2x from '../ui/icons/back-to-list@2x.png?no-inline'

// 立體小圖：設計稿的檔原樣複製，1 倍與 2 倍各一張。檔名用功能代號。
// 匯入時加 ?no-inline：小於建置預設門檻的圖也照樣輸出成檔案，不內嵌成 data: 網址，
// 像素比 2 的螢幕才看得出載的是 2 倍那一張，圖片請求也才攔得下來（圖載不到時的樣子要驗）。
export const BACK_TO_LIST_ICON = Object.freeze({ src: backToList, src2x: backToList2x, width: 18, height: 20 })
