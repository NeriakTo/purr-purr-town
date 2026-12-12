import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import AgentPayrollDetails from './AgentPayrollDetails.jsx'
import { findFunction, openFunction } from '../app/functions.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { openDutyHistoryDestination } from '../board/board-history-destination.js'
import { SKIP_REASONS } from '../checkin/checkin-model.js'
import { machineDate, useDeviceDate } from '../map/today.js'
import { agentUndoOptions } from '../ops/undo.definitions.js'
import { createBatchUndoOperation, createUndoOperation } from '../ops/undo.js'
import { openVillagerPassport } from '../passport/open-passport.js'
import { usePassportSettlements } from '../passport/passport-data.js'
import { openTaskOverview } from '../task-overview/open-task-overview.js'
import { publishOverviewChange } from '../task-overview/task-overview-write.js'
import { editSnapshot } from '../today/edit-task.js'
import { openEditTask } from '../today/today-entries.js'
import { taskTypesOf } from '../today/today-model.js'
import { commentCorrectionLabel, isCommentCorrection, openCommentCorrection } from './agent-history-comments.js'
import {
  announcementFullText, announcementPreview, classroomChanges, classroomCorrectionSubject, classroomSubject, isClassroom,
  openClassroomCorrection,
} from './agent-history-classroom.js'
import {
  isManagement, isPayroll, managementChanges, managementCorrectionSubject, managementOriginalText, managementSubject,
  openManagementCorrection,
} from './agent-history-management.js'
import {
  actionLabel, agentHistoryBatches, changeDescription, commentSubject, currentProduct, historyCurrencyNames, isCheckIn, isCorrection, isProduct,
  isSchoolwork, ledgerShopSubject, productChanges, productOriginal, requiresReview, resultLabels,
  schoolworkChanges, schoolworkOriginal, schoolworkSubject, signed, studentLabel, useAgentHistoryDate,
} from './agent-history-model.js'

const staleCodes = new Set(['ALREADY_UNDONE', 'STALE_STATE', 'UNDO_CONFLICT'])
const staleMessage = '資料已變更，請核對更新後的紀錄。'
const remind = '誤撤時，可回原畫面重新記錄。'
const backLabel = '回到小野摘要'

function batchStatus({ counts, batch }) {
  const texts = []
  if (counts.undone) texts.push('已撤銷 ' + counts.undone + ' 筆')
  if (counts.previous) texts.push('先前已撤銷 ' + counts.previous + ' 筆')
  if (counts.review) texts.push(counts.review + ' 筆需處理')
  if (texts.length) return texts.join('，')
  if (!counts.committed) return '原本未成立'
  return batch.undone ? '未撤銷' : '已記錄'
}

function ledgerDestination(member) {
  if (member.type === 'tx.correct') return { transactionId: member.root_transaction_id, backLabel }
  if (member.type === 'shop.purchase') return { transactionId: member.transaction_id, backLabel }
  if (member.type === 'inventory.use') return { itemId: member.item_id, backLabel }
  return null
}

function openCurrent(member, trigger) {
  const options = ledgerDestination(member) ?? (isCorrection(member) ? {
    correctionId: member.correction_id, backLabel,
    originalText: member.type === 'correction.set_due' ? schoolworkOriginal(member) : '',
  } :
    isCheckIn(member) ? { taskId: member.task_id } : { transactionId: member.transaction_id })
  openVillagerPassport({ studentId: member.student.id, title: studentLabel(member.student) }, trigger, options)
}

function MemberRow({ member, reversal, disabled, onUndo, onCorrect, currencyNames, rows, deviceDate }) {
  const description = changeDescription(member)
  const subject = !reversal && (commentSubject(member) || ledgerShopSubject(member, currencyNames))
  const { student } = member
  const destination = ledgerDestination(member)
  const canView = student && (destination ? member.result === 'changed' && (destination.transactionId || destination.itemId) :
    requiresReview(member) && (isCorrection(member) ? member.correction_id : member.task_id || member.transaction_id))
  const product = isProduct(member)
  const classroom = !reversal && isClassroom(member)
  const classroomTarget = classroom && classroomSubject(member)
  const management = !reversal && isManagement(member)
  const managementTarget = !reversal && (management || isPayroll(member)) && managementSubject(member, rows)
  const managementCorrection = management && managementCorrectionSubject(member, deviceDate)
  const comment = isCommentCorrection(member)
  const canCorrect = !reversal && (isSchoolwork(member) || product || classroom || managementCorrection || comment) && member.result === 'correctable'
  const label = actionLabel(member, reversal)
  return <><tr data-agent-result={member.result}>
    <td>{studentLabel(student)}</td>
    <td>{classroom || management || managementTarget ? <span>{label}</span> : label}{subject && <span className="ppt-agent-history__change">{subject}</span>}
      {classroomTarget && <span className="ppt-agent-history__classroom-subject">{classroomTarget}</span>}
      {managementTarget && <span className="ppt-agent-history__classroom-subject">{managementTarget}</span>}
      {reversal && member.by === 'teacher' && <span className="ppt-agent-history__change">你在網站上記的</span>}
    </td>
    <td>{resultLabels[member.result]}{description && <span className="ppt-agent-history__change">{description}</span>}</td>
    <td className="ppt-agent-history__operation">
      {member.can_undo && <button type="button" className="ppt-button" disabled={disabled}
        onClick={() => onUndo(member)}>撤銷這筆</button>}
      {canView && <button type="button" className="ppt-button"
        onClick={event => openCurrent(member, event.currentTarget)}>查看現況</button>}
      {canCorrect && <button type="button" className="ppt-button"
        aria-label={comment ? commentCorrectionLabel(member) : '前往更正：' + (classroom ? classroomCorrectionSubject(member) :
          product ? member.product?.name ?? '商品' : managementCorrection || schoolworkSubject(member))}
        onClick={event => onCorrect(member, event.currentTarget)}>前往更正</button>}
    </td>
  </tr><MemberDetails member={member} reversal={reversal} schoolwork={!reversal && isSchoolwork(member)}
    product={product && !reversal} classroom={classroom} rows={rows} currencyNames={currencyNames} /></>
}

function MemberDetails({ member, reversal, schoolwork, product, classroom, rows, currencyNames }) {
  const changes = product ? productChanges(member, currentProduct(member, rows), currencyNames) :
    schoolwork ? schoolworkChanges(member) : classroom ? classroomChanges(member, rows) :
      !reversal && isManagement(member) ? managementChanges(member, rows, currencyNames) : []
  const fullText = classroom ? announcementFullText(member, changes) : []
  const isVoid = schoolwork && member.type === 'task.void'
  const amounts = isVoid || reversal ? member.reversal_amounts ?? [] : []
  const cancelled = member.cancelled_proposal_count ?? 0
  const unresolved = isVoid ? member.unresolved_legacy_effect_count ?? 0 : 0
  const payroll = !reversal && member.committed && isPayroll(member)
  if (!changes.length && !fullText.length && !amounts.length && !cancelled && !unresolved && !payroll) return null
  return <tr className="ppt-agent-history__values"><td colSpan={4}>
    {changes.length > 0 && <table aria-label="前後值" className={product ? 'ppt-agent-history__product-values' : undefined}>
      <thead><tr><td /><th scope="col">修改前</th><th scope="col">修改後</th></tr></thead>
      <tbody>{changes.map(({ key, field, label, before, after }) =>
        <tr key={key ?? label}><th scope="row">{label}</th>
          <td>{field === 'text' && classroom ?
            <span className="ppt-agent-history__classroom-subject">{announcementPreview(before)}</span> : before}</td>
          <td>{field === 'text' && classroom ?
            <span className="ppt-agent-history__classroom-subject">{announcementPreview(after)}</span> : after}</td>
        </tr>)}</tbody>
    </table>}
    {fullText.length > 0 && <details className="ppt-agent-history__announcement">
      <summary>查看完整內容</summary>
      {fullText.map(({ label, text }, index) => <div key={index}>
        {label && <strong>{label}</strong>}
        <p>{text}</p>
      </div>)}
    </details>}
    {amounts.length > 0 && <ul>{amounts.map(({ student, amount }) =>
      <li key={student.id}>{studentLabel(student)} {signed(amount)}</li>)}</ul>}
    {cancelled > 0 && <p>{cancelled} 筆{SKIP_REASONS.PROPOSAL_PENDING}已取消</p>}
    {unresolved > 0 && <p>{unresolved} 筆舊紀錄的扣分還沒裁決，這次沒有退</p>}
    {payroll && <AgentPayrollDetails member={member} currencyNames={currencyNames} />}
  </td></tr>
}

function AgentBatch({ item, expanded, onToggle, onUndo, onCorrect, busy, disabled, staleTarget, success, currencyNames, rows, deviceDate }) {
  const { batch, timeLabel, summary, members, counts, reversal } = item
  const id = useId()
  const toggle = useRef(null)
  const canExpand = !reversal || counts.committed > 0
  const canUndoBatch = !batch.undone && members.some(member => member.can_undo)
  function undo(member) {
    toggle.current?.focus({ preventScroll: true })
    onUndo(batch, member)
  }
  return <article className="ppt-history__card" data-agent-batch={item.id}>
    <button type="button" className="ppt-button ppt-agent-history__toggle"
      ref={toggle} aria-label={canExpand ? (expanded ? '收起 ' : '展開 ') + timeLabel + ' ' + summary : undefined}
      aria-expanded={canExpand ? expanded : undefined} aria-controls={expanded ? id : undefined} onClick={onToggle}
      disabled={!canExpand}>
      <time dateTime={batch.effective_at}>{timeLabel}</time>
      <span>{summary}</span>
      <span className="ppt-agent-history__summary-result">{batchStatus(item)}</span>
      {canExpand && (expanded ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />)}
    </button>
    {expanded && <div className="ppt-history__people ppt-agent-history__detail" id={id}>
      <div className="ppt-history__card-head ppt-agent-history__toolbar">
        <h3>逐筆明細</h3>
        {canUndoBatch && <button type="button" className="ppt-button ppt-button--primary"
          disabled={disabled} onClick={() => undo()}>撤銷這批</button>}
      </div>
      {(busy || batch.undone || success || reversal) && <div className="ppt-agent-history__notice" role="status">
        {busy ? '正在撤銷…' : <>
          <strong>已撤銷 {counts.undone} 筆{counts.previous ? '，先前已撤銷 ' + counts.previous + ' 筆' : ''}
            {counts.review ? '，' + counts.review + ' 筆需處理' : ''}</strong>
          <div>{remind}</div>
        </>}
      </div>}
      <table className="ppt-agent-history__table" aria-label="逐筆明細">
        <thead><tr><th scope="col">學生</th><th scope="col">小野的動作</th><th scope="col">結果</th>
          <th scope="col" aria-label="操作"></th></tr></thead>
        <tbody>{members.map((member, index) =>
          <MemberRow key={member.op_id ?? index} member={member} reversal={reversal} currencyNames={currencyNames} rows={rows}
            disabled={disabled || staleTarget === member.op_id} onUndo={undo} onCorrect={onCorrect} deviceDate={deviceDate} />)}</tbody>
      </table>
    </div>}
  </article>
}

function representsUndo(op, batch) {
  return (op.type === 'batch.undo' && op.payload.batch_id === batch.batch_id) ||
    (op.type === 'op.undo' && batch.members?.some(member => member.op_id === op.payload.target_op_id))
}

export default function AgentHistory({ context, data, writeDisabled, hidden }) {
  const { db, scope, isActive, close } = context
  const { date, current, options, setDate } = useAgentHistoryDate()
  const deviceDate = machineDate(useDeviceDate())
  const events = usePassportSettlements(scope)
  const [expanded, setExpanded] = useState(null)
  const [attempt, setAttempt] = useState(null)
  const [starting, setStarting] = useState(false)
  const [localError, setLocalError] = useState('')
  const flight = useRef(false)
  const batches = data ? agentHistoryBatches(data.agentBatches, date, data.attention, data.rows) : []
  const currencyNames = data && historyCurrencyNames(data.rows)
  const attention = data?.attention.find(row => row.operation.op_id === attempt?.opId)
  const event = events[attempt?.opId]
  const stale = staleCodes.has(attention?.code)
  const error = localError || (stale || (event?.outcome === 'rejected' && !attention) ? staleMessage :
    attention || ['cancelled', 'programmer_error'].includes(event?.outcome) ?
    '撤銷未完成，請確認目前的紀錄。' : '')
  const attemptedBatch = data?.agentBatches.find(batch => batch.batch_id === attempt?.batchId)
  const target = attemptedBatch?.members?.find(member => member.op_id === attempt?.target)
  const finished = event?.outcome === 'committed' && (attempt?.target ?
    target?.can_undo === false : attemptedBatch?.undone)
  const pending = attempt && !error && !finished
  const staleBatch = stale && data?.agentBatches.find(batch => batch.batch_id === attempt.batchId)
  const sameStaleBasis = staleBatch && (attention.code === 'STALE_STATE' ?
    staleBatch.op_count === attempt.count : staleBatch.members.some(row => row.op_id === attempt.target && row.can_undo))

  useEffect(() => {
    if (stale) getSyncRuntime()?.requestRead(scope)
  }, [attempt?.opId, scope, stale])

  function correct(member, opener) {
    if (!isActive()) return
    if (member.type === 'duty.set') {
      const originalText = managementOriginalText(managementChanges(member, data.rows, currencyNames))
      openDutyHistoryDestination(scope, member.date, originalText, close)
      return
    }
    if (isManagement(member)) {
      setLocalError(openManagementCorrection(member, data.rows, currencyNames, opener, backLabel) ?? '')
      return
    }
    if (isClassroom(member)) {
      setLocalError(openClassroomCorrection(member, data.rows, scope, opener, backLabel) ?? '')
      return
    }
    if (isCommentCorrection(member)) {
      setLocalError(openCommentCorrection(member, data.rows, opener, backLabel) ?? '')
      return
    }
    if (isProduct(member)) {
      const product = currentProduct(member, data.rows)
      if (!product) setLocalError('暫時找不到這個商品。')
      else {
        setLocalError('')
        void openFunction('settings', { returnFocus: opener, backLabel, tab: 'shop', productId: member.product.id,
          originalText: productOriginal(member, product, currencyNames) })
      }
      return
    }
    if (isCorrection(member)) {
      if (member.student && member.correction_id) openCurrent(member, opener)
      else setLocalError('暫時找不到這一輪訂正。')
      return
    }
    const taskId = member.task_id
    const task = data.rows.find(row => row.entity === 'task' && row.key.task_id === taskId)
    if (member.type === 'task.void' || member.type === 'task.restore' || task?.value?.voided) {
      openTaskOverview(findFunction('tasks'), { returnFocus: opener, backLabel, destinationTaskId: taskId })
    } else {
      const edit = editSnapshot(task)
      if (edit) openEditTask({ taskId, edit, taskTypes: taskTypesOf(data.rows) }, opener,
        { backLabel, requireWorkPage: false, originalText: member.type === 'task.update' ? schoolworkOriginal(member) : '' })
      else setLocalError('暫時讀不到可編輯的作業。')
    }
  }

  async function undo(batch, member) {
    if (!isActive() || flight.current || pending) return
    if (sameStaleBasis && batch.batch_id === attempt.batchId &&
      (!attempt.target || member?.op_id === attempt.target)) return
    const runtime = getSyncRuntime()
    if (!runtime?.isConnectionReady()) {
      setLocalError('目前無法連線，請在連線後再試。')
      return
    }
    flight.current = true
    setStarting(true)
    setLocalError('')
    try {
      const options = { ...runtime.operationOptions, checkCreateInTransaction: () => isActive() ? undefined : { kind: 'inactive' } }
      const result = member ? await createUndoOperation(db, scope, {
        op_id: member.op_id, type: member.type,
      }, agentUndoOptions(batch, options, member),
      member.type === 'tx.correct' ? undefined : { status: 'committed', changes: member.changes }) :
        await createBatchUndoOperation(db, scope, batch, options)
      if (!isActive()) return
      if (result.kind === 'created') {
        setAttempt({ batchId: batch.batch_id, count: batch.op_count, target: member?.op_id, opId: result.operation.op_id })
        publishOverviewChange()
      } else if (result.kind === 'agent_batch_stale') {
        setLocalError(staleMessage)
        runtime.requestRead(scope)
      } else if (result.kind !== 'undo_pending') {
        setLocalError('撤銷未送出，請再試一次。')
      }
    } catch {
      if (isActive()) setLocalError('撤銷未送出，請再試一次。')
    } finally {
      flight.current = false
      if (isActive()) setStarting(false)
    }
  }

  return <div className="ppt-history__scroll ppt-agent-history" hidden={hidden}>
    {data === null && <p role="alert">讀不到小野的動作。</p>}
    {error && <p role="alert">{error}</p>}
    {data && <>
      <p className="ppt-history__period ppt-agent-history__scope"><strong>{data.classroomName}</strong>
        <select aria-label="日期" value={date} onChange={event => setDate(event.currentTarget.value)}>
          {options.map(option => <option key={option.date} value={option.date}>{option.label}</option>)}
        </select></p>
      {!batches.length && <p className="ppt-agent-history__empty">
        {date === current ? '小野今天還沒有動作' : '小野這天沒有動作'}</p>}
      {batches.map(item => {
        const { batch } = item
        const attempted = !item.reversal && attempt?.batchId === batch.batch_id
        const busy = !item.reversal && ((pending && attempted) || data.queue.some(op => representsUndo(op, batch)))
        return <AgentBatch key={item.id} item={item} expanded={expanded === item.id} currencyNames={currencyNames} rows={data.rows} deviceDate={deviceDate}
          onToggle={() => setExpanded(expanded === item.id ? null : item.id)}
          onUndo={undo} onCorrect={correct} disabled={writeDisabled || starting || pending || busy ||
            (sameStaleBasis && attempted && !attempt.target)}
          staleTarget={sameStaleBasis && attempted ? attempt.target : undefined}
          busy={busy} success={attempted && finished} />
      })}
    </>}
  </div>
}
