import { FUNCTIONS } from '../app/functions.js'

// 小鎮地圖頁的九個功能入口：功能代號表裡開視窗的九個，順序和名稱照代號表（地圖、清單都用這一份）。
export const MAP_FUNCTIONS = Object.freeze(FUNCTIONS.filter(item => item.kind === 'dialog'))
