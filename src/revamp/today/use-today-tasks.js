import { useMemo } from 'react'
import { useAssignmentRows } from '../read/use-assignment-rows.js'
import { useViewedDay } from '../journal/viewed-day.js'
import { projectors } from '../ops/index.js'
import { editSnapshot } from './edit-task.js'
import { buildTodayTasks } from './today-model.js'

// 今日任務讀整班的預估結果（老師剛改、還在待送的也算進去），依日誌條選取的日期計算。
// 讀到之前回 undefined（畫面不畫任務卡，不先閃 0）；之後回 buildTodayTasks 的結果。
// 發布表單的預設截止日依裝置日期計算。
export function useTodayTasks() {
  const projected = useAssignmentRows(projectors)
  const { date, today } = useViewedDay()
  return useMemo(() => {
    if (projected === undefined) return undefined
    const { rows } = projected
    const model = buildTodayTasks({ rows, date, today })
    const tasks = new Map(rows.filter(row => row.entity === 'task').map(row => [row.key.task_id, row]))
    const knownTaskIds = [...tasks].filter(([, row]) => row.rev !== null).map(([id]) => id)
    const cards = model.cards.map(card => ({
      ...card, edit: editSnapshot(tasks.get(card.taskId)), taskTypes: model.form.taskTypes,
    }))
    return { ...model, cards, form: { ...model.form, knownTaskIds } }
  }, [projected, date, today])
}
