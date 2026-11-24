import { useMemo } from 'react'
import { useProjectedRows } from '../app/use-app.js'
import { machineDate, useDeviceDate } from '../map/today.js'
import { projectors } from '../ops/index.js'
import { buildTodayTasks } from './today-model.js'

// 今日任務讀整班的預估結果（老師剛改、還在待送的也算進去），用這台裝置的今天算。
// 讀到之前回 undefined（畫面不畫任務卡，不先閃 0）；之後回 buildTodayTasks 的結果。
// 之後改成看日誌條選取的日期時，只要把下面 date 的來源換掉。
export function useTodayTasks() {
  const projected = useProjectedRows(projectors)
  const date = machineDate(useDeviceDate())
  return useMemo(() => (projected === undefined ? undefined : buildTodayTasks({ rows: projected.rows, date })), [projected, date])
}
