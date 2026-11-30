import { appStore } from '../../app/app-store.js'
import { dialogStack } from '../../app/dialog-stack.js'
import { enterClass, readEntryPage } from '../../app/entry-page.js'
import { applyReadRowsInTransaction, listConfirmedRowsByEntity } from '../../data/confirmed-data.js'
import { runStorageTransaction } from '../../storage/queue-storage.js'
import { readIslandLayout } from '../../map/island-layout.js'
import { watchIsland } from '../../map/island-lifecycle.js'
import { readLiveIslandArtwork } from '../../map/map-artwork.js'
import { DEMO_SCOPE, seedDemoClass } from '../demo/demo-class.js'

// 測試入口：小鎮地圖頁用。經進班函式重新進假資料班級、把假資料班名改成指定的字、
// 讀假資料帳號的進班開關、列出目前開著的視窗是由哪個代號開的。
// 寫進真的本機資料庫，畫面走真的讀取路徑；每次寫完發一次資料變更通知。
export const name = 'mapPage'

// 像登入選班那一包選完班一樣：先離開目前班級，再經進班函式進假資料班級（依進班開關決定先到哪一頁）。
// 本機若還沒有假資料班級（例如另開的瀏覽器），先寫進去。回傳進到哪一頁。
async function reenter() {
  const db = await appStore.whenDatabaseReady()
  await seedDemoClass(db, { now: Date.now() })
  appStore.setCurrentClass(null)
  appStore.notifyDataChanged()
  return enterClass(DEMO_SCOPE)
}

function enterCached(scope = DEMO_SCOPE) {
  return enterClass({ ...scope, classroomName: '測試班' })
}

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

async function readDemoEntryPage() {
  return readEntryPage(await appStore.whenDatabaseReady(), DEMO_SCOPE.accountId)
}

// 驗「入口都經功能代號開視窗」用：經 openFunction 開的視窗，鍵是「function:代號」。
const dialogKeys = () => dialogStack.getStack().map(entry => entry.key)

export function create() {
  let liveIsland
  function selectLiveIsland() {
    liveIsland = {
      readArtwork: readLiveIslandArtwork,
      watch: (area, onFallback) => watchIsland(area, {
        load: () => import('../../map/island-scene.js'),
        readLayout: target => readIslandLayout(target, readLiveIslandArtwork(target)),
        onFallback,
      }),
    }
  }
  return Object.freeze({
    reenter, enterCached, renameClass, readEntryPage: readDemoEntryPage, dialogKeys,
    selectLiveIsland, liveIsland: () => liveIsland,
  })
}
