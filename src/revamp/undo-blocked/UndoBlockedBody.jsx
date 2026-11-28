import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { UNDO_BLOCKED_TEXT } from './undo-blocked-cards.js'
import './undo-blocked.css'

// 撤不了小框的內容（標題「這一筆撤不了」由巢狀確認小框畫）。由上到下：
// 小字（這一筆是誰、哪一份、想復原什麼）、「現在」與「誰改的」兩列、「可以走的路」、說明句（有的張才有）、
// 各條路（一段字加一顆按鈕）、底部「關掉」。資料字由呼叫端給；who 是 null 時「誰改的」整列不畫。
// 只關小框的路與「關掉」呼叫 close；其餘的路呼叫 onPath(路的代號, { close })，小框關不關由呼叫端決定。
export default function UndoBlockedBody({ subject, now, who, note, paths, onPath, close }) {
  return (
    <>
      <p className="ppt-undo-blocked__subject">{subject}</p>
      <dl className="ppt-undo-blocked__facts">
        <dt>{UNDO_BLOCKED_TEXT.now}</dt>
        <dd>{now}</dd>
        {who !== null && (
          <>
            <dt>{UNDO_BLOCKED_TEXT.who}</dt>
            <dd>{who}</dd>
          </>
        )}
      </dl>
      <h3 className="ppt-undo-blocked__heading">{UNDO_BLOCKED_TEXT.paths}</h3>
      {note !== null && <p className="ppt-undo-blocked__note">{note}</p>}
      <ul className="ppt-undo-blocked__paths">
        {paths.map(path => (
          <li key={path.pathKey} className="ppt-undo-blocked__path">
            <span className="ppt-undo-blocked__path-text">{path.text}</span>
            <NestedButton onClick={path.closesOnly ? close : () => onPath(path.pathKey, { close })}>{path.button}</NestedButton>
          </li>
        ))}
      </ul>
      <NestedActions>
        <NestedButton onClick={close}>{UNDO_BLOCKED_TEXT.close}</NestedButton>
      </NestedActions>
    </>
  )
}
