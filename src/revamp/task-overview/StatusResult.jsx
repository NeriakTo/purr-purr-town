import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { STATUS } from '../passport/passport-model.js'
import { OverviewButton } from './TaskOverview.jsx'
import { statusDeduction, summarizeStatusResult } from './task-overview-write.js'

export default function StatusResult({ result, card, outcomes, restores, error, busy, onRestore, onLocate, onClose }) {
  const reason = useClassWritePolicy()?.reason
  if (!result) return error ? <p role="alert">{error}</p> : null
  const summary = summarizeStatusResult(outcomes)
  const restoreSummary = summarizeStatusResult(restores)
  const deduction = statusDeduction(outcomes, result.taskId, result.estimates)
  const restorable = !result.restoreStarted && outcomes.some(({ kind, receipt }) =>
    kind === 'pending' || kind === 'unknown' || (kind === 'committed' && receipt?.result?.noop === false))
  return <div role="status" className="ppt-task-overview__result">
    <div>
      <b>{[result.title, result.name, STATUS[result.status]].filter(Boolean).join(' · ')}</b>
      <div className="ppt-task-overview__row">
        {summary.committed > 0 && <span>已成立 {summary.committed} 筆</span>}
        {summary.pending > 0 && <span>待送 {summary.pending}</span>}
        {deduction?.pending > 0 && <span>扣分 {deduction.pending}（預估）</span>}
        {deduction?.actual > 0 && <span>扣 {deduction.actual} 分</span>}
        {restoreSummary.committed > 0 && <span>已復原 {restoreSummary.committed} 筆</span>}
        {restoreSummary.pending > 0 && <span>待送 {restoreSummary.pending}</span>}
      </div>
      {(error || summary.rejected > 0) && <span role="alert">{error || '有變更未送成。'}</span>}
      {restoreSummary.rejected > 0 && <span role="alert">復原失敗，請再試一次。</span>}
      {result.restoreBlocked && <span>要復原請先恢復這份作業</span>}
    </div>
    {restorable && (result.restoreBlocked && card?.voided
      ? <OverviewButton onClick={onLocate}>去恢復</OverviewButton>
      : <OverviewButton onClick={onRestore} disabled={Boolean(reason && !summary.pending) || busy || (result.restoreBlocked && card?.queued)}>
        {result.restoreBlocked ? '再復原一次' : '復原'}
      </OverviewButton>)}
    <OverviewButton onClick={onClose}>關掉</OverviewButton>
  </div>
}
