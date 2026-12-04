import { createRetryableImport, DeferredLoadError } from '../ui/deferred-load.js'

const load = createRetryableImport(() => import('./exceljs.js'), () => import.meta.resolve('./exceljs.js'))

export async function loadExcel() {
  const { default: excel } = await load()
  return excel
}

export function spreadsheetErrorMessage(error, fallback = '匯出失敗，請再試一次。') {
  return error instanceof DeferredLoadError && error.offline
    ? '第一次匯出需要連線。連上網路後再試一次。'
    : fallback
}
