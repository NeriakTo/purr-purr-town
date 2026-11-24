import homeStudy from './icons/home-study.png?no-inline'
import homeStudy2x from './icons/home-study@2x.png?no-inline'
import villagePlaza from './icons/village-plaza.png?no-inline'
import villagePlaza2x from './icons/village-plaza@2x.png?no-inline'

// 村民廣場用到的兩組立體小圖：設計稿的檔原樣複製，1 倍與 2 倍各一張。
// 匯入時加 ?no-inline：小於建置預設門檻的圖也照樣輸出成檔案，像素比 2 的螢幕才載 2 倍那一張，圖片請求也攔得下來。
const icon = (src, src2x, size) => Object.freeze({ src, src2x, size })

// 標題列「村民廣場」左邊（20×20）。
export const PLAZA_ICON = icon(villagePlaza, villagePlaza2x, 20)
// 卡片右上的在家自學標記（16×16）。
export const HOME_STUDY_ICON = icon(homeStudy, homeStudy2x, 16)
