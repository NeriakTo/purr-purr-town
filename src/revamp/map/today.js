import { useSyncExternalStore } from 'react'

// 頂列的日期：這台裝置當天的日期，寫成「2026/11/15」。
const pad = value => String(value).padStart(2, '0')

export function formatDeviceDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new TypeError('需要有效的日期')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`
}

// <time datetime> 用的寫法：「2026/11/15」換成「2026-11-15」。
export const machineDate = shown => shown.replaceAll('/', '-')

// 每分鐘看一次日期；日期沒變時拿到同一個字串，畫面不重畫。過了午夜一分鐘內換成新的一天。
const CHECK_MS = 60_000

function subscribe(onChange) {
  const timer = setInterval(onChange, CHECK_MS)
  return () => clearInterval(timer)
}

const readToday = () => formatDeviceDate(new Date())

export function useDeviceDate() {
  return useSyncExternalStore(subscribe, readToday, readToday)
}
