import { useAssignmentRows } from '../read/use-assignment-rows.js'
import { useViewedDay } from '../journal/viewed-day.js'
import { projectors } from '../ops/index.js'
import { completionRate, rateRowsOf } from './completion-rate.js'

// 頁首的達成率：讀整班的預估結果（老師剛改、還在待送的狀態也算進去），依日誌條選取的日期計算。
// 讀到之前回 undefined（畫面不畫百分比與填色）；之後回 0 到 1 的比例或「沒有作業」。
export function useCompletionRate() {
  const projected = useAssignmentRows(projectors)
  const { date } = useViewedDay()
  if (projected === undefined) return undefined
  return completionRate({ ...rateRowsOf(projected.rows), date })
}
