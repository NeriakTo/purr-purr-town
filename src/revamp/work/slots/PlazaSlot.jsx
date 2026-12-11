import CheckinPlaza from '../../checkin/CheckinPlaza.jsx'
import CheckinResult from '../../checkin-result/CheckinResult.jsx'
import Plaza from '../../plaza/Plaza.jsx'

// 第三欄的掛載點：村民廣場（標題列、小隊與村民卡、待分配、在家自學與轉出）。內容都在 src/revamp/plaza/。
export default function PlazaSlot({ checkin, result, overview }) {
  return checkin.active ? <CheckinPlaza key={checkin.active.taskId} controller={checkin} /> :
    <Plaza resultRound={result.visible ? result.model.round : undefined} overview={overview}>
      <CheckinResult result={result} />
    </Plaza>
}
