import { useLayoutEffect, useRef } from 'react'
import { useAppState } from '../app/use-app.js'
import { machineDate, useDeviceDate } from '../map/today.js'
import LineIcon from '../plaza/LineIcon.jsx'
import Icon from '../ui/Icon.jsx'
import { openBoardEditor } from './board-editor.js'
import DutyCard from './DutyCard.jsx'
import { useBoardData } from './board-data.js'
import { useBoardPreview } from './board-preview.js'
import boardIcon from './icons/board.png?no-inline'
import boardIcon2x from './icons/board@2x.png?no-inline'
import './board.css'

export default function Board() {
  const { scope } = useAppState()
  const date = machineDate(useDeviceDate())
  const preview = useBoardPreview(scope, date)
  const live = useBoardData(scope, date)
  const board = live && (preview ? { ...live.data, eligibleRoster: undefined, ...preview.data } : live.data)
  const duty = board && <DutyCard key={JSON.stringify([scope?.accountId, scope?.classId, date, board.jobId])} board={board} actions={preview?.actions ?? live.actions} />
  const longRoster = board?.roster.length > 4
  const closeEditor = useRef(null)
  useLayoutEffect(() => () => closeEditor.current?.(), [scope, date])

  function edit(event) {
    closeEditor.current = openBoardEditor({ scope, date, opener: event.currentTarget })
  }

  return (
    <section className="ppt-board">
      <header className="ppt-board__head">
        <h2><Icon src={boardIcon} src2x={boardIcon2x} size={20} />村莊布告欄</h2>
        {board && <button className="ppt-board-btn ppt-board__gear" type="button" title="編輯村莊布告欄"
          aria-label="編輯村莊布告欄" aria-haspopup="dialog" disabled={!preview} onClick={edit}><LineIcon name="gear" /></button>}
      </header>
      {!longRoster && duty}
      {board && (
        <div className="ppt-work-scroll ppt-board__scroll">
          {longRoster && duty}
          {board.notes.length ? board.notes.map(note => (
            <div key={note.id} className="ppt-board__note" data-board-color={note.color}
              style={{ '--ppt-board-note-turn': `${note.rotation}deg` }}>{note.text}{board.activity?.some(entry => entry.id === note.id && (entry.kind === 'adding' || entry.kind === 'saving')) && (
                <span className="ppt-board__badge">待送</span>
              )}</div>
          )) : <p className="ppt-board__empty">目前沒有公告</p>}
        </div>
      )}
    </section>
  )
}
