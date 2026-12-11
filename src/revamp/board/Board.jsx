import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useLayoutEffect, useRef } from 'react'
import { useAppState } from '../app/use-app.js'
import { closeDialog } from '../app/dialog-stack.js'
import { machineDate, useDeviceDate } from '../map/today.js'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import Icon from '../ui/Icon.jsx'
import { openBoardEditor } from './board-editor.js'
import DutyCard from './DutyCard.jsx'
import { useBoardData } from './board-data.js'
import { useBoardHistoryDestination } from './board-history-destination.js'
import { useBoardPreview } from './board-preview.js'
import boardIcon from './icons/board.png?no-inline'
import boardIcon2x from './icons/board@2x.png?no-inline'
import './board.css'

export default function Board() {
  const reason = useClassWritePolicy()?.reason
  const { scope } = useAppState()
  const date = machineDate(useDeviceDate())
  const preview = useBoardPreview(scope, date)
  const live = useBoardData(scope, date)
  const board = live && (preview ? { ...live.data, eligibleRoster: undefined, payReceipt: undefined, ...preview.data } : live.data)
  const destination = useBoardHistoryDestination(scope, date, Boolean(board))
  const historical = preview ? null : live?.historical
  const closeHistory = useRef(null)
  const payButton = useRef(null)
  const duty = board && <DutyCard key={JSON.stringify([scope?.accountId, scope?.classId, date, board.jobId])}
    board={board} writeReason={reason} actions={preview?.actions ?? live.actions} payButton={payButton} destination={destination}
    onPay={historical ? () => openHistory(historical, payButton, closeHistory) : undefined} />
  const longRoster = board?.roster.length > 4
  const closeEditor = useRef(null)
  useLayoutEffect(() => () => closeEditor.current?.(), [scope, date])
  useLayoutEffect(() => {
    if (!historical) return
    openHistory(historical, payButton, closeHistory)
    return () => closeHistoryDialog(closeHistory)
  }, [historical])

  function edit(event) {
    closeEditor.current = openBoardEditor({ scope, date, opener: event.currentTarget })
  }

  return (
    <section className="ppt-board ppt-look-panel">
      <header className="ppt-board__head ppt-look-panel__head">
        <h2 className="ppt-look-panel__title"><Icon src={boardIcon} src2x={boardIcon2x} size={20} />村莊布告欄</h2>
        {board && <button className="ppt-look-icon-btn ppt-board__edit" type="button" title="編輯村莊布告欄"
          aria-label="編輯村莊布告欄" aria-haspopup="dialog" onClick={edit}>
          <AppearanceIcon><path d="M4.5 19.5h4l10-10a2.1 2.1 0 0 0-3-3l-10 10z"/><path d="M13.5 8l2.5 2.5"/></AppearanceIcon>
        </button>}
      </header>
      {!longRoster && duty}
      {board && (
        <div className="ppt-work-scroll ppt-look-scroll ppt-board__scroll">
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

function openHistory(historical, payButton, closeHistory) {
  closeHistoryDialog(closeHistory)
  const id = openNestedDialog({
    title: '這天可能已發過薪資',
    returnFocus: payButton.current,
    content: ({ close }) => <HistoricalPayPrompt close={close} confirm={historical.confirm} />,
  })
  closeHistory.current = () => closeDialog(id)
}

function HistoricalPayPrompt({ close, confirm }) {
  const reason = useClassWritePolicy()?.reason
  return <>
        <p>請先核對存摺。</p>
        {reason && <p role="status">{reason}</p>}
        <NestedActions>
          <NestedButton onClick={close}>取消</NestedButton>
          <NestedButton primary disabled={Boolean(reason)} onClick={() => { close(); void confirm() }}>仍要發放</NestedButton>
        </NestedActions>
  </>
}

function closeHistoryDialog(closeHistory) {
  closeHistory.current?.()
  closeHistory.current = null
}
