import { STATUS } from '../passport/passport-model.js'
import { OverviewButton } from './TaskOverview.jsx'
import { summarizeStatusResult } from './task-overview-write.js'

export default function StatusResult({ result, card, outcomes, error, busy, onRestore, onLocate, onClose }) {
  if (!result) return error ? <p role="alert">{error}</p> : null
  const summary = summarizeStatusResult(outcomes)
  const restorable = !result.restoreStarted && outcomes.some(({ kind, receipt }) =>
    kind === 'pending' || kind === 'unknown' || (kind === 'committed' && receipt?.result?.noop === false))
  return <div role="status" className="ppt-task-overview__result">
    <div>
      <b>{result.title} · {STATUS[result.status]}</b>
      <div className="ppt-task-overview__row">
        {summary.committed > 0 && <span>已成立 {summary.committed} 筆</span>}
        {summary.pending > 0 && <span>待送 {summary.pending}</span>}
      </div>
      {(error || summary.rejected > 0) && <span role="alert">{error || '有變更未送成。'}</span>}
      {result.restoreBlocked && <span>要復原請先恢復這份作業</span>}
    </div>
    {restorable && (result.restoreBlocked && card?.voided
      ? <OverviewButton onClick={onLocate}>去恢復</OverviewButton>
      : <OverviewButton onClick={onRestore} disabled={busy || (result.restoreBlocked && card?.queued)}>
        {result.restoreBlocked ? '再復原一次' : '復原'}
      </OverviewButton>)}
    <OverviewButton onClick={onClose}>關掉</OverviewButton>
  </div>
}
