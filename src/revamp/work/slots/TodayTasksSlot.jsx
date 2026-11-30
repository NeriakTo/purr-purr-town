import CorrectionTracking from '../../correction/CorrectionTracking.jsx'
import TodayTasks from '../../today/TodayTasks.jsx'

export default function TodayTasksSlot({ checkin, taskCheckin }) {
  return <>
    <TodayTasks checkin={checkin} taskCheckin={taskCheckin} />
    <CorrectionTracking />
  </>
}
