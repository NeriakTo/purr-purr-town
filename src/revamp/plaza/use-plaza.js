import { useMemo } from 'react'
import { useAssignmentRows } from '../read/use-assignment-rows.js'
import { assignmentSummary } from '../read/task-assignments.js'
import { useViewedDay } from '../journal/viewed-day.js'
import { projectors } from '../ops/index.js'
import { squadSnapshot } from '../squad-management/squad-model.js'
import { buildPlaza } from './plaza-model.js'

// 村民廣場讀整班的預估結果（老師剛改、還在待送的也算進去），依日誌條選取的日期計算。
// 讀到之前回 undefined（畫面不畫數字與卡片，不先閃 0）；之後回 buildPlaza 的結果。
// 村民欠交依裝置日期計算。
export function usePlaza(taskId) {
  const projected = useAssignmentRows(projectors)
  const { date, today } = useViewedDay()
  return useMemo(() => {
    if (projected === undefined) return undefined
    const plaza = buildPlaza({ rows: projected.rows, date, today })
    if (taskId) return { ...plaza, assignment: assignmentSummary(projected.rows, plaza.taskStatuses.tasks.get(taskId)) }
    return { ...plaza, addGroups: [...squadSnapshot(projected.rows).groups.values()] }
  }, [projected, date, today, taskId])
}
