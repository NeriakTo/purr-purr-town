import { listConfirmedRowsByEntity } from '../data/confirmed-data.js'
import { readProjectedRows } from '../data/predicted-data.js'
import { appStore } from './app-store.js'

// 畫面讀資料的入口。只做三件事：取得目前的 scope、呼叫已併入的畫面讀取介面、資料可能變了的訂閱與通知。
// 回傳的就是畫面讀取介面原本的形狀，不多包一層、不改欄名：
// - readProjected(projectors) → { rows, unprojectedOperations }（同 readProjectedRows）
// - readEntity(entity) → ConfirmedRow[]（同 listConfirmedRowsByEntity）
// 預估函式的對照表由呼叫端傳入；請用模組層的常數，每次重畫都傳新物件會讓 React 端一直重讀。

export const NO_PROJECTORS = Object.freeze({})

export class ReadContextError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ReadContextError'
    this.code = 'NO_CURRENT_CLASS'
  }
}

export function createDataAccess(store) {
  function context() {
    const { db, scope } = store.getState()
    if (!db || !scope) throw new ReadContextError('還沒有目前班級或本機資料庫，無法讀取')
    return { db, scope }
  }

  return {
    getCurrentScope: () => store.getState().scope,
    async readProjected(projectors = NO_PROJECTORS) {
      const { db, scope } = context()
      return readProjectedRows(db, scope, projectors)
    },
    async readEntity(entity) {
      const { db, scope } = context()
      return listConfirmedRowsByEntity(db, scope, entity)
    },
    subscribeDataChanged: listener => store.subscribeDataChanged(listener),
    notifyDataChanged: () => store.notifyDataChanged(),
  }
}

export const dataAccess = createDataAccess(appStore)

export const getCurrentScope = () => dataAccess.getCurrentScope()
export const readProjected = projectors => dataAccess.readProjected(projectors)
export const readEntity = entity => dataAccess.readEntity(entity)
export const subscribeDataChanged = listener => dataAccess.subscribeDataChanged(listener)
export const notifyDataChanged = () => dataAccess.notifyDataChanged()
