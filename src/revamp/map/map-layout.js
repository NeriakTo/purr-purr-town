import { FUNCTIONS } from '../app/functions.js'

// 小鎮地圖頁的九個功能入口：功能代號表裡開視窗的九個，順序和名稱照代號表（地圖、清單都用這一份）。
export const MAP_FUNCTIONS = Object.freeze(FUNCTIONS.filter(item => item.kind === 'dialog'))

// 九棟按鈕左上角在地圖區裡的位置（左、上，地圖區寬高的百分比），照地圖頁定案稿的位置表，順序同上。
export const BUILDING_POSITIONS = Object.freeze({
  tasks: Object.freeze([12, 16]),
  history: Object.freeze([33, 11]),
  shop: Object.freeze([54, 14]),
  wealth: Object.freeze([73, 22]),
  tools: Object.freeze([15, 42]),
  seating: Object.freeze([72, 48]),
  squads: Object.freeze([18, 68]),
  comments: Object.freeze([40, 72]),
  settings: Object.freeze([62, 70]),
})

// 中央廣場的位置（等同進入小鎮），132×84。
export const PLAZA_POSITION = Object.freeze([42, 40])
export const PLAZA_SIZE = Object.freeze([132, 84])

// 九棟按鈕的三級尺寸（看 .ppt-shell 容器寬度）：寬都是 118；
// 1180 以上高 100、1440 以上高 124，加高的量三分之二往上（名牌跟著往上）、三分之一往下。
// 樣式寫在 map-page.css，這張表給測試與之後疊建築圖的包對照。
export const BUILDING_TIERS = Object.freeze([
  Object.freeze({ minWidth: 0, width: 118, height: 76, raise: 0 }),
  Object.freeze({ minWidth: 1180, width: 118, height: 100, raise: 16 }),
  Object.freeze({ minWidth: 1440, width: 118, height: 124, raise: 32 }),
])

export function buildingTier(containerWidth) {
  return BUILDING_TIERS.findLast(tier => containerWidth >= tier.minWidth)
}

// 寫在按鈕 style 上的位置。
export const positionStyle = ([left, top]) => ({ left: `${left}%`, top: `${top}%` })
