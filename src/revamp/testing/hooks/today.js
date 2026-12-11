import { appStore } from '../../app/app-store.js'
import { getSyncRuntime } from '../../app/sync-runtime-browser.js'
import { applyReadRowsInTransaction, listConfirmedRowsByEntity } from '../../data/confirmed-data.js'
import { createOperation } from '../../ops/index.js'
import { runStorageTransaction } from '../../storage/queue-storage.js'
import { setPublishResult } from '../../today/publish-result.js'
import { taskName } from '../../today/today-model.js'
import { DEMO_SCOPE } from '../demo/demo-class.js'
import { updatedRow } from './plaza.js'

// 測試入口：今日任務用。改作業列的欄位、寫一列任務類型設定，
// 以及經 createOperation 建一筆改作業或作廢作業的待送（只給瀏覽器測試驗「讀的是預估結果」與待送標記，產品畫面不呼叫）。
// 列照讀取同步寫列的同一條路（applyReadRowsInTransaction）寫進真的本機資料庫，形狀照樣本 read-state.json；
// 改既有的列時版本加 1。每次寫完發一次資料變更通知。作業列本身用 workPage.seedTodayTasks 造。
export const name = 'today'

const TASK_FIELDS = new Set(['title', 'page_text', 'published_on', 'due_on', 'voided'])

function requireChanges(changes, allowed) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new TypeError('changes 要是物件')
  for (const field of Object.keys(changes)) {
    if (!allowed.has(field)) throw new TypeError(`不能改這個欄位：${field}`)
  }
}

// 純函式：既有的作業列改幾個欄位（只能改標題、頁碼、發布日、截止日、作廢），版本加 1。
export function changedTaskRow(row, changes) {
  requireChanges(changes, TASK_FIELDS)
  return updatedRow(row, changes)
}

// 純函式：任務類型設定列（setting 的 key 是 taskTypes，值包在 value.value 裡）。
export function taskTypesRow(list, rev = 1) {
  return { entity: 'setting', key: { key: 'taskTypes' }, rev, value: { value: list } }
}

async function database() {
  return appStore.whenDatabaseReady()
}

async function rowsOf(entity) {
  return listConfirmedRowsByEntity(await database(), DEMO_SCOPE, entity)
}

async function write(rows) {
  await runStorageTransaction(await database(), ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, DEMO_SCOPE, rows))
  appStore.notifyDataChanged()
}

async function taskRow(taskId) {
  const task = (await rowsOf('task')).find(row => row.key.task_id === taskId)
  if (!task) throw new Error(`沒有作業 ${taskId}，先呼叫 workPage.seedTodayTasks()`)
  return task
}

async function setTaskFields({ taskId, changes }) {
  await write([changedTaskRow(await taskRow(taskId), changes)])
}

async function setTaskTypes(list) {
  if (!Array.isArray(list)) throw new TypeError('list 要是陣列')
  const current = (await rowsOf('setting')).find(row => row.key.key === 'taskTypes')
  await write([current ? updatedRow(current, { value: list }) : taskTypesRow(list)])
}

async function pend(type, input, db) {
  const result = await createOperation(db ?? await database(), DEMO_SCOPE, type, input, {
    randomUUID: () => globalThis.crypto.randomUUID(),
    now: () => Date.now(),
  })
  if (result.kind !== 'created') throw new Error(`建不出 ${type} 的待送：${result.kind}`)
  appStore.notifyDataChanged()
  return result.operation
}

async function pendTaskCreate(input) {
  const db = await database()
  const { op_id: opId, payload } = await pend('task.create', input, db)
  setPublishResult(db, DEMO_SCOPE, { opId, taskId: payload.task_id, name: taskName(payload), dueOn: payload.due_on, status: 'pending' })
  getSyncRuntime()?.wake()
  return opId
}

// 改作業（標題、類型、頁碼、截止日）的待送。回傳操作編號。
async function pendTaskUpdate({ taskId, changes }) {
  if (!changes || typeof changes !== 'object') throw new TypeError('changes 要是物件')
  await taskRow(taskId)
  return (await pend('task.update', { ...changes, task_id: taskId })).op_id
}

// 作廢作業的待送（已扣的分不退）。回傳操作編號。
async function pendTaskVoid({ taskId }) {
  await taskRow(taskId)
  return (await pend('task.void', { task_id: taskId, reverse_effects: false })).op_id
}

export function create() {
  return Object.freeze({ setTaskFields, setTaskTypes, pendTaskCreate, pendTaskUpdate, pendTaskVoid })
}
