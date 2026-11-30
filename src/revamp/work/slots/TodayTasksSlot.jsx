import { useAppState } from '../../app/use-app.js'
import TodayTasks from '../../today/TodayTasks.jsx'

export default function TodayTasksSlot({ checkin, taskCheckin }) {
  const { scope } = useAppState()
  return <TodayTasks key={JSON.stringify([scope?.accountId, scope?.classId])} checkin={checkin} taskCheckin={taskCheckin} />
}
