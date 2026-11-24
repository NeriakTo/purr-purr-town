import { appStore } from '../../app/app-store.js'
import { applyReadRowsInTransaction, listConfirmedRowsByEntity } from '../../data/confirmed-data.js'
import { runStorageTransaction } from '../../storage/queue-storage.js'
import { DEMO_SCOPE } from '../demo/demo-class.js'

// 測試入口：小鎮地圖頁用。把假資料班名改成指定的字。
// 寫進真的本機資料庫，畫面走真的讀取路徑；每次寫完發一次資料變更通知。
export const name = 'mapPage'

// 照讀取同步寫列的同一條路（applyReadRowsInTransaction）寫 class 那一列；版號加一才蓋得過去。
async function renameClass(newName) {
  if (typeof newName !== 'string' || !newName) throw new TypeError('班名要是非空字串')
  const db = await appStore.whenDatabaseReady()
  const [current] = await listConfirmedRowsByEntity(db, DEMO_SCOPE, 'class')
  if (!current) throw new Error('沒有假資料班級，先呼叫 demoClass.enter()')
  const row = { entity: 'class', key: current.key, rev: current.rev + 1, value: { ...current.value, name: newName } }
  await runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, DEMO_SCOPE, [row]))
  appStore.notifyDataChanged()
}

export function create() {
  return Object.freeze({ renameClass })
}
