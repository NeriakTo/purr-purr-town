import { useProjectedRows } from '../app/use-app.js'
import { machineDate, useDeviceDate } from '../map/today.js'
import { projectors } from '../ops/index.js'
import { completionRate, rateRowsOf } from './completion-rate.js'

// 頁首的達成率：讀整班的預估結果（老師剛改、還在待送的狀態也算進去），用這台裝置的今天算。
// 讀到之前回 undefined（畫面不畫百分比與填色）；之後回 0 到 1 的比例或「沒有作業」。
// 之後改成看日誌條選取的日期時，只要把下面 date 的來源換掉。
export function useCompletionRate() {
  const projected = useProjectedRows(projectors)
  const date = machineDate(useDeviceDate())
  if (projected === undefined) return undefined
  return completionRate({ ...rateRowsOf(projected.rows), date })
}
