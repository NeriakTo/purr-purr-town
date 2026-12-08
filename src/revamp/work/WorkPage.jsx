import { useCheckin } from '../checkin/use-checkin.js'
import { useCheckinResult } from '../checkin-result/use-checkin-result.js'
import BoardSlot from './slots/BoardSlot.jsx'
import JournalSlot from './slots/JournalSlot.jsx'
import PlazaSlot from './slots/PlazaSlot.jsx'
import TodayTasksSlot from './slots/TodayTasksSlot.jsx'
import { useTaskCheckin } from './use-task-checkin.js'
import './work-page.css'

// 工作畫面頁首以下的骨架：三欄（村莊日誌與布告欄、今日任務、村民廣場），每欄是一個白底欄框，頂端一條切面細帶。
// 欄框裡直接放各欄的掛載點，之後各欄的包只改自己那一個掛載點的檔：
//   第一欄：JournalSlot（上段）、BoardSlot（下段）；第二欄：TodayTasksSlot；第三欄：PlazaSlot。
// 欄框不另外命名成區域（名稱「工作畫面」的區域只有入口骨架那一個）。
// 容器 1024 以上三欄並排、左兩欄固定在畫面上；1024 以下由上到下排成一欄。外圍的冰藍切面也在 work-page.css。
export default function WorkPage() {
  const checkin = useCheckin()
  const localResult = useCheckinResult(checkin.active?.taskId)
  const taskCheckin = useTaskCheckin(checkin, localResult)
  return (
    <div className="ppt-work-page">
      <div className="ppt-work-col ppt-work-col--journal" data-ppt-work-col="1">
        <JournalSlot />
        <BoardSlot />
      </div>
      <div className="ppt-work-col ppt-work-col--today ppt-look-panel" data-ppt-work-col="2">
        <TodayTasksSlot checkin={checkin} taskCheckin={taskCheckin} />
      </div>
      <div className="ppt-work-col ppt-work-col--plaza" data-ppt-work-col="3">
        <PlazaSlot checkin={checkin} result={taskCheckin.result} overview={taskCheckin.overview} />
      </div>
    </div>
  )
}
