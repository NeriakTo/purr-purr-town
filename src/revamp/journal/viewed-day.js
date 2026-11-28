import { useSyncExternalStore } from 'react'
import { formatDeviceDate, machineDate, useDeviceDate } from '../map/today.js'

const listeners = new Set()
let selectedDay = null

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const snapshot = () => selectedDay
const serverSnapshot = () => null

function select(day) {
  if (day === selectedDay) return
  selectedDay = day
  for (const listener of listeners) listener()
}

export function useViewedDay() {
  const today = machineDate(useDeviceDate())
  const selected = useSyncExternalStore(subscribe, snapshot, serverSnapshot)
  return { date: selected ?? today, today }
}

// 供月曆和其他入口選日期。命令式呼叫當下判斷裝置日期，選到今天就恢復跟隨。
export function showDay(date) {
  const today = machineDate(formatDeviceDate(new Date()))
  select(date === today ? null : date)
}

export function backToToday() {
  select(null)
}
