import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { STATUS } from '../passport/passport-model.js'
import { summarizeStatusResult } from '../task-overview/task-overview-write.js'
import { historySummary } from './history-result.js'
import './history-result.css'

export default function HistoryResult({ actions, onClose }) {
  const reason = useClassWritePolicy()?.reason
  const { result, outcomes, restores, cancelled, error, busy } = actions
  if (!result) return error ? <p role="alert">{error}</p> : null
  const summary = historySummary(result, outcomes)
  const undo = summarizeStatusResult(restores)
  return <div className="ppt-history__result" role="status">
    <div>
      <strong>{[result.title, result.name, STATUS[result.status]].filter(Boolean).join(' · ')}</strong>
      <div className="ppt-history__result-values">
        {summary.pending > 0 && <span>待送 {summary.pending}</span>}
        {summary.estimate > 0 && <span>扣分 {summary.estimate}（預估）</span>}
        {summary.committed > 0 && <span>已成立 {summary.committed} 筆</span>}
        {summary.deduction > 0 && <span>扣 {summary.deduction} 分</span>}
        {summary.refund > 0 && <span>退回 {summary.refund} 分</span>}
        {undo.pending > 0 && <span>待送 {undo.pending}</span>}
        {undo.committed + cancelled > 0 && <span>已復原 {undo.committed + cancelled} 筆</span>}
      </div>
      {result.skipped > 0 && <div>{result.skipped}位有舊資料，要逐一回答</div>}
      {summary.oldDay && <div>這一天的每日獎勵不會自動補發</div>}
      {(error || summary.error) && <div role="alert">{error || summary.error}</div>}
      {undo.rejected > 0 && <div role="alert">復原失敗，請再試一次。</div>}
    </div>
    <div className="ppt-history__actions">
      {summary.restorable && actions.restore && <button type="button" className="ppt-button" disabled={busy || Boolean(reason && !summary.pending)}
        onClick={event => void actions.restore(event.currentTarget)}>復原</button>}
      <button type="button" className="ppt-button" onClick={onClose}>關掉</button>
    </div>
  </div>
}
