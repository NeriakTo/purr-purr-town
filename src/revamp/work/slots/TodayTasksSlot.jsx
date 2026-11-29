import TodayTasks from '../../today/TodayTasks.jsx'

// 第二欄的掛載點：今日任務（標題列、發布新任務、任務卡與「更多」）。內容都在 src/revamp/today/。
// 稿上第二欄下半的訂正追蹤不在這裡，由訂正那一包接。
export default function TodayTasksSlot({ checkin, taskCheckin }) {
  return <TodayTasks checkin={checkin} taskCheckin={taskCheckin} />
}
