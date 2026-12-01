import { appStore } from '../../app/app-store.js'
import { applyReadRowsInTransaction } from '../../data/confirmed-data.js'
import { formatDeviceDate, machineDate } from '../../map/today.js'
import { runStorageTransaction } from '../../storage/queue-storage.js'
import { nextDay } from '../../today/today-model.js'
import { DEMO_SCOPE } from './demo-class.js'

export async function seedDemoProjection(db, now) {
  const today = machineDate(formatDeviceDate(new Date(now)))
  const tomorrow = nextDay(today)
  const later = nextDay(nextDay(tomorrow))
  const tasks = [
    { title: '數學習作', page_text: 'p.13', due_on: tomorrow },
    { title: '國語習作', page_text: '第 4 課', due_on: tomorrow },
    { title: '社會習作', page_text: 'p.5', due_on: later },
    { title: '自然習作', page_text: 'p.9', due_on: nextDay(later) },
  ]
  const day = today.replaceAll('-', '')
  const rows = tasks.map((task, index) => ({
    entity: 'task',
    key: { task_id: `00000000-0000-4000-8000-${day}003${index}` },
    rev: 1,
    value: { ...task, task_type: '作業', published_on: today, voided: false },
  }))
  await runStorageTransaction(db, ['localLogin', 'confirmedRows'], 'readwrite', tx =>
    applyReadRowsInTransaction(tx, DEMO_SCOPE, rows))
}

export async function enterLoadingDemo(enter) {
  const { entryWait } = appStore
  const token = entryWait.start(DEMO_SCOPE.accountId)
  try {
    // 只在示範裡留出可觀察的時間。
    await new Promise(resolve => setTimeout(resolve, 1800))
  } finally {
    entryWait.end(token)
  }
  if (entryWait.isCurrent(token)) await enter()
}

export function consumeDemoFault(location, history) {
  const url = new URL(location.href)
  if (url.searchParams.get('demo') !== '1' || url.searchParams.get('scenario') !== 'v33-error') return false
  url.searchParams.delete('scenario')
  history.replaceState(history.state, '', url)
  return true
}
