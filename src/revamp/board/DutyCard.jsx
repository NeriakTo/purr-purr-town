import { useId, useState } from 'react'
import Avatar from '../avatar/Avatar.jsx'
import LineIcon from '../plaza/LineIcon.jsx'
import { SettingsHistoryOriginal } from '../settings/settings-history-destination.jsx'
import { parseSeats, payState, validSeat } from './board-model.js'

export default function DutyCard({ board, actions, payButton, onPay, writeReason, destination }) {
  const { students, jobs, jobId, roster, paid = {}, pendingPay = false, pendingRoster = false,
    pendingJob, jobRejected, rosterRejected, payRejected, payReceipt } = board
  const [selecting, setSelecting] = useState(false)
  const [draft, setDraft] = useState(null)
  const [invalid, setInvalid] = useState(false)
  const formId = useId()
  const rangeId = useId()
  const members = roster.map(id => students.find(student => student.id === id)).filter(Boolean)
  const seats = students.map(student => student.seat).filter(validSeat)
  const showInput = !roster.length || draft !== null
  const showRange = invalid && seats.length > 0
  const payment = payState(board.eligibleRoster ?? roster, paid, pendingPay || pendingRoster)
  const paidCount = Object.keys(paid).length
  const amounts = new Set(Object.values(paid))

  async function submit(event) {
    event.preventDefault()
    if (writeReason || !actions || pendingPay || pendingRoster) return
    const selected = parseSeats(draft ?? '', students)
    if (!selected) {
      setInvalid(true)
      return
    }
    const result = await actions.setRoster(selected)
    if (result?.kind === 'created') {
      setDraft(current => current === draft ? null : current)
      setInvalid(false)
      destination?.complete()
    }
  }

  if (!jobId) {
    return (
      <div className="ppt-board__duty" {...destination?.cardProps}>
        <div className="ppt-board__duty-head"><strong>值日生設定</strong></div>
        <SettingsHistoryOriginal destination={destination} />
        {writeReason && <p role="status">{writeReason}</p>}
        {jobRejected && !pendingJob && <p role="alert">值日職務沒有存</p>}
        <div className="ppt-board__choices">
          <button className="ppt-look-btn" type="button" disabled={Boolean(writeReason) || !actions?.createJob} onClick={actions?.createJob}>一鍵建立</button>
          <button className="ppt-look-btn" type="button" disabled={Boolean(writeReason) || !actions?.selectJob} aria-expanded={selecting}
            onClick={() => setSelecting(open => !open)}>從現有選擇</button>
        </div>
        {selecting && (jobs.length ? (
          <div className="ppt-board__jobs">
            {jobs.map(job => <button className="ppt-look-btn" key={job.id} type="button" disabled={Boolean(writeReason)} onClick={() => actions.selectJob(job.id)}>{job.title}</button>)}
          </div>
        ) : <p>尚無職務，請先到設定中新增</p>)}
      </div>
    )
  }

  return (
    <form id={formId} className="ppt-board__duty" onSubmit={submit} {...destination?.cardProps}>
      <div className="ppt-board__duty-head">
        <strong>今日值日生</strong>
        {showInput ? (
          <button className="ppt-look-btn ppt-look-btn--primary" type="submit" title="確定值日生" disabled={Boolean(writeReason) || !actions || pendingPay || pendingRoster}>確定</button>
        ) : (
          <button className="ppt-look-pill ppt-look-pill--mint" type="button" ref={payButton}
            title={payment.kind === 'paid' ? '已發放' : pendingPay ? '待送' : '發放值日薪資'}
            aria-label={payment.kind === 'paid' ? '已發放' : undefined}
            disabled={Boolean(writeReason) || !actions || pendingRoster || payment.kind !== 'unpaid'} onClick={onPay ?? actions?.pay}>
            {payment.kind === 'paid' ? <LineIcon name="ok" /> : pendingPay ? '待送' : '發薪'}
          </button>
        )}
      </div>
      <SettingsHistoryOriginal destination={destination} />
      {writeReason && <p role="status">{writeReason}</p>}
      {members.length > 0 && (
        <ul className="ppt-board__members">
          {members.map(member => <li key={member.id}>
            <Avatar value={member.avatar} size={40} displaySize={22} preferHighDensity />
            <span><strong>{member.seat}</strong> 號 {member.name}</span>
          </li>)}
        </ul>
      )}
      {(pendingRoster || pendingJob) && <p role="status">待送</p>}
      {rosterRejected && <p role="alert">值日名單沒有存</p>}
      {payRejected && <p role="alert">發薪沒成功</p>}
      {payReceipt && (
        <div role="status">
          {payReceipt.paid > 0 && <p>這次發給 {payReceipt.paid} 人</p>}
          {payReceipt.alreadyPaid > 0 && <p>{payReceipt.alreadyPaid} 人已領過</p>}
          {payReceipt.legacy > 0 && <p>{payReceipt.legacy} 人待確認</p>}
          {!payReceipt.paid && !payReceipt.alreadyPaid && !payReceipt.legacy && <p>這次沒有發放</p>}
        </div>
      )}
      {payment.kind === 'paid' && <p className="ppt-board__paid">
        {payment.amount !== undefined ? `已發放 ${payment.amount} pt / 人` :
          amounts.size > 1 ? '已發放，各人點數不同' : '已發放'}
      </p>}
      {payment.kind !== 'paid' && paidCount > 0 && <p className="ppt-board__paid">已發給 {paidCount} 人</p>}
      {showInput ? (
        <>
          <input aria-label="值日生座號" placeholder="輸入座號（如 3 12）" autoComplete="off"
            data-history-field={destination ? '' : undefined}
            disabled={Boolean(writeReason) || !actions || pendingPay || pendingRoster} aria-invalid={invalid} aria-describedby={showRange ? rangeId : undefined}
            value={draft ?? ''} onChange={event => { setDraft(event.target.value); setInvalid(false) }} />
          {showRange && <p id={rangeId}>座號範圍 {Math.min(...seats)}~{Math.max(...seats)}，空格或逗號分隔</p>}
        </>
      ) : (
        <button className="ppt-look-pill ppt-look-pill--gray ppt-board__reset" type="button" disabled={Boolean(writeReason) || !actions || pendingPay || pendingRoster}
          data-history-field={destination ? '' : undefined}
          onClick={() => setDraft(members.map(member => member.seat).join(' '))}>重新設定</button>
      )}
    </form>
  )
}
