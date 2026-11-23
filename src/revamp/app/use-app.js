import { useSyncExternalStore } from 'react'
import { appStore } from './app-store.js'
import { dialogStack } from './dialog-stack.js'

// React 端讀入口狀態與視窗堆疊。狀態變了才重畫，不另外包一層。

export function useAppState() {
  return useSyncExternalStore(appStore.subscribe, appStore.getState)
}

export function useCurrentPage() {
  return useAppState().page
}

export function useDialogStack() {
  return useSyncExternalStore(dialogStack.subscribe, dialogStack.getStack)
}
