import backToList from '../ui/icons/back-to-list.png?no-inline'
import backToList2x from '../ui/icons/back-to-list@2x.png?no-inline'
import comments from '../ui/icons/comments.png?no-inline'
import comments2x from '../ui/icons/comments@2x.png?no-inline'
import history from '../ui/icons/history.png?no-inline'
import history2x from '../ui/icons/history@2x.png?no-inline'
import seating from '../ui/icons/seating.png?no-inline'
import seating2x from '../ui/icons/seating@2x.png?no-inline'
import settings from '../ui/icons/settings.png?no-inline'
import settings2x from '../ui/icons/settings@2x.png?no-inline'
import shop from '../ui/icons/shop.png?no-inline'
import shop2x from '../ui/icons/shop@2x.png?no-inline'
import squads from '../ui/icons/squads.png?no-inline'
import squads2x from '../ui/icons/squads@2x.png?no-inline'
import tasks from '../ui/icons/tasks.png?no-inline'
import tasks2x from '../ui/icons/tasks@2x.png?no-inline'
import tools from '../ui/icons/tools.png?no-inline'
import tools2x from '../ui/icons/tools@2x.png?no-inline'
import wealth from '../ui/icons/wealth.png?no-inline'
import wealth2x from '../ui/icons/wealth@2x.png?no-inline'

// 立體小圖：設計稿的檔原樣複製，1 倍與 2 倍各一張。檔名用功能代號。
// 匯入時加 ?no-inline：小於建置預設門檻的圖也照樣輸出成檔案，不內嵌成 data: 網址，
// 像素比 2 的螢幕才看得出載的是 2 倍那一張，圖片請求也才攔得下來（圖載不到時的樣子要驗）。
const functionIcon = (src, src2x) => Object.freeze({ src, src2x, width: 36, height: 26 })

// 九個功能的小圖，順序和功能代號表（app/functions.js）相同。
export const FUNCTION_ICONS = Object.freeze({
  tasks: functionIcon(tasks, tasks2x),
  history: functionIcon(history, history2x),
  shop: functionIcon(shop, shop2x),
  wealth: functionIcon(wealth, wealth2x),
  tools: functionIcon(tools, tools2x),
  seating: functionIcon(seating, seating2x),
  squads: functionIcon(squads, squads2x),
  comments: functionIcon(comments, comments2x),
  settings: functionIcon(settings, settings2x),
})

export const BACK_TO_LIST_ICON = Object.freeze({ src: backToList, src2x: backToList2x, width: 18, height: 20 })
