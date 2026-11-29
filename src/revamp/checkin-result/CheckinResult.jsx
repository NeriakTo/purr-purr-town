import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { openConnectionDialog } from '../app/connection-dialog.js'
import { useAppState, useDialogStack } from '../app/use-app.js'
import { STATUSES } from '../checkin/checkin-model.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { openVillagerPassport } from '../passport/open-passport.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { openToConfirm } from '../plaza/plaza-entries.js'
import { openUndoBlocked } from '../undo-blocked/open-undo-blocked.js'
import { buildCheckinResult, planResultConfirmation } from './result-model.js'
import { mergeLocalEvidence } from './round-evidence.js'
import { readCheckinHistory } from './result-storage.js'
import { useCheckinResult } from './use-checkin-result.js'
import './checkin-result.css'

const clockFormat = new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const numberFormat = new Intl.NumberFormat('zh-TW')
const statusLabel = mark => STATUSES[mark]?.[0] ?? mark
const points = amount => numberFormat.format(amount)
const stage = (scope, round) => ({ scope, roundId: round.roundId })
const sameRound = (result, identity) => result.scope === identity.scope && result.model?.round.roundId === identity.roundId
const emptyRounds = new Map()
const emptyCache = { subscribe: () => () => {}, getSnapshot: () => emptyRounds }

function summaryText(model) {
  const { buckets, restored } = model
  const waiting = `待送 ${buckets.pending}、需要處理 ${buckets.attention}`
  return restored ? `已復原 ${buckets.undone}、已放棄沒送出 ${buckets.abandoned}、${waiting}`
    : `已成立 ${buckets.established}、${waiting}${model.remote && model.unconfirmed ? `、${model.unconfirmed} 筆尚未確認` : ''}`
}

function ResultSummary({ model, announce = false }) {
  const { restored, deduction, estimated, reward, remainingDeduction } = model
  return <div className="ppt-checkin-result__summary" role={announce ? 'status' : undefined}>
    <p>{summaryText(model)}</p>
    <p className="ppt-checkin-result__effects">
      {!restored && <span>準時 {model.onTime} 人、沒交 {model.missing} 人</span>}
      {deduction !== null && <span>{restored ? '扣分退回' : '扣分'} {points(deduction)}{estimated && '（預估）'}</span>}
      {Boolean(reward) && <span>每日任務獎勵 {reward > 0 ? '+' : '−'}{points(Math.abs(reward))}</span>}
      {remainingDeduction > 0 && <span>撤不了 {model.rows.filter(row => row.result.state === 'conflict' && row.result.remainingDeduction > 0).length} 筆仍扣 {points(remainingDeduction)}</span>}
    </p>
  </div>
}

function ResultButton({ children, onClick, buttonRef, disabled, className, label }) {
  return <button ref={buttonRef} type="button" className={['ppt-button', className].filter(Boolean).join(' ')}
    aria-label={label} disabled={disabled} onClick={onClick}>{children}</button>
}

function RowPoints({ row, restored }) {
  const { deduction, estimated, reward, remainingDeduction } = row.result
  return <>
    {deduction != null && <p>
      {deduction !== 0 && ((deduction > 0) === restored ? '+' : '−')}{points(Math.abs(deduction))}
      {estimated && deduction !== 0 && '（預估）'}
    </p>}
    {remainingDeduction > 0 && <p>扣 {points(remainingDeduction)} 未退</p>}
    {Boolean(reward) && <p>每日任務獎勵 {reward > 0 ? '+' : '−'}{points(Math.abs(reward))}</p>}
  </>
}

function afterCloseFocus(opener, fallback) {
  requestAnimationFrame(() => {
    if (!opener?.isConnected) fallback?.()?.focus({ preventScroll: true })
  })
}

function openConfirm(identity, opener, { retryId, fallback, failed = false } = {}) {
  let id
  const close = () => {
    closeDialog(id)
    afterCloseFocus(opener, fallback)
  }
  id = openDialog({
    title: failed ? '沒有存進這台裝置' : '復原這次點收？',
    key: 'checkin-result-confirm', variant: 'compact', returnFocus: opener,
    onRequestClose: close,
    initialFocus: failed ? undefined : '.ppt-checkin-result-confirm__cancel',
    content: <ConfirmBody identity={identity} retryId={retryId} failed={failed} close={close} onFailure={() => {
      if (!dialogStack.getStack().some(entry => entry.id === id)) return
      closeDialog(id)
      openConfirm(identity, opener, { retryId, fallback, failed: true })
    }} />,
  })
  return id
}

function ConfirmBody({ identity, retryId, failed, close, onFailure }) {
  const result = useCheckinResult(undefined, identity.roundId)
  const busy = useRef(false)
  const [saving, setSaving] = useState(false)
  const ready = sameRound(result, identity)
  const cancel = useRef(null)
  useLayoutEffect(() => {
    const button = cancel.current
    const dialog = button?.closest('[data-ppt-dialog]')
    if (ready && !failed && dialog && document.activeElement === dialog) {
      button.focus({ preventScroll: true })
    }
  }, [ready, failed])
  if (!ready) return null
  const plan = planResultConfirmation(result.model, retryId)
  const canConfirm = !saving && Boolean(plan.restore.length || plan.abandon.length)

  async function confirm() {
    if (busy.current || !canConfirm || appStore.getState().scope !== identity.scope) return
    busy.current = true
    setSaving(true)
    try {
      const response = await result.confirm(plan, retryId)
      if (appStore.getState().scope !== identity.scope) return
      if (response === 'failed' && !failed) onFailure()
      if (response === 'updated') close()
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  if (failed) return <div className="ppt-checkin-result-confirm">
    <p className="ppt-checkin-result-confirm__error">這次的復原沒有存進這台裝置，一筆都沒有復原</p>
    <p>明細與村民卡都沒有改，可以再試一次</p>
    <NestedActions>
      <NestedButton onClick={close}>關掉</NestedButton>
      <NestedButton className="ppt-button--danger" disabled={!canConfirm} onClick={confirm}>再試一次</NestedButton>
    </NestedActions>
  </div>

  return <div className="ppt-checkin-result-confirm">
    <ul role="list">
      <li>已成立的 {plan.restore.length} 筆各送一筆復原。</li>
      <li>還沒送出的 {plan.abandon.length} 筆放棄。</li>
      <li>{plan.uncommitted.length} 筆沒有成立，不用復原。</li>
    </ul>
    <p><strong>復原之後不能再取消，要重收請再點收一次。</strong></p>
    <NestedActions>
      <ResultButton buttonRef={cancel} className="ppt-checkin-result-confirm__cancel" onClick={close}>取消</ResultButton>
      <NestedButton className="ppt-button--danger" disabled={!canConfirm} onClick={confirm}>確認復原</NestedButton>
    </NestedActions>
  </div>
}

async function readBlocked(identity, row) {
  if (!row.undo.receipt) return row.undo.blocked
  const { db } = appStore.getState()
  const snapshot = await readCheckinHistory(db, identity.scope, { roundId: identity.roundId }).catch(() => null)
  if (snapshot?.round.roundId !== identity.roundId) return null
  const current = snapshot.round.rows.find(item => item.opId === row.opId)
  return current?.undo?.opId === row.undo.opId ? current.undo.blocked : null
}

function DetailAction({ row, model, identity, fallback }) {
  const path = row.result.path
  const action = {
    blocked: '怎麼處理', retry: '再復原一次', connection: '連線與待送', confirmation: '去待確認', restore: '去改在學',
  }[path]
  if (!action || (path === 'blocked' && !row.undo?.blocked)) return null

  async function activate(opener) {
    if (path === 'connection') openConnectionDialog({ returnFocus: opener })
    if (path === 'confirmation') openToConfirm(opener)
    if (path === 'retry') openConfirm(identity, opener, { retryId: row.opId, fallback })
    if (path === 'blocked') {
      const stackTop = dialogStack.getStack().at(-1)?.id
      const target = await readBlocked(identity, row)
      if (!target || appStore.getState().scope !== identity.scope || !opener.isConnected ||
          dialogStack.getStack().at(-1)?.id !== stackTop) return
      const { card, now, who, hiddenPaths, studentName = row.name, title = model.round.title } = target
      openUndoBlocked({
        card, now, who, hiddenPaths, canRefund: Boolean(target.refundTransactionId),
        subject: `${studentName}，${title}，復原${statusLabel(row.mark)}`,
        returnFocus: opener,
        async onPath(path, { close }) {
          if (path !== 'refund-deduction') return
          const dialogId = dialogStack.getStack().at(-1)?.id
          const current = await readBlocked(identity, row)
          if (!current?.refundTransactionId || appStore.getState().scope !== identity.scope ||
              dialogStack.getStack().at(-1)?.id !== dialogId) return
          close()
          const title = current.seat == null ? current.studentName : `${current.seat}號 ${current.studentName}`
          openVillagerPassport({ studentId: row.studentId, title }, opener, { transactionId: current.refundTransactionId })
        },
      })
    }
  }

  return <ResultButton disabled={path === 'restore'} onClick={event => { void activate(event.currentTarget) }}>{action}</ResultButton>
}

function Detail({ identity, cache = emptyCache, remoteOnly }) {
  const result = useCheckinResult(undefined, identity.roundId)
  const { scope, syncInputs } = useAppState()
  const rounds = useSyncExternalStore(cache.subscribe, cache.getSnapshot, emptyCache.getSnapshot)
  const heading = useRef(null)
  if (scope !== identity.scope) return null
  const remote = rounds.get(identity.roundId)
  const local = !remoteOnly && sameRound(result, identity) ? result.snapshot : null
  const snapshot = mergeLocalEvidence(local, remote)
  if (!snapshot) return null
  const model = buildCheckinResult(snapshot.round, { ...snapshot, offline: syncInputs.offline, remote: remoteOnly })
  const { round } = model
  const fallback = () => heading.current
  const context = model.remote ? `${round.title}，${clockFormat.format(round.createdAt)}・${model.rows.length} 筆`
    : `${round.title}，${clockFormat.format(round.createdAt)} 送出 ${model.rows.length} 筆`
  return <div className="ppt-checkin-result-detail">
    <p ref={heading} tabIndex={-1} className="ppt-checkin-result-detail__context">
      {model.restored ? `${round.title}，復原這次點收的逐筆結果` : context}
    </p>
    <div className="ppt-checkin-result-detail__summary">
      <ResultSummary model={model} announce />
      {model.canOpenConfirm && <ResultButton className="ppt-button--caution" onClick={event => openConfirm(identity, event.currentTarget, { fallback })}>
        復原這次點收
      </ResultButton>}
    </div>
    <div className="ppt-checkin-result-detail__scroll">
      <table aria-label="點收明細">
        <thead><tr><th scope="col">學生</th><th scope="col">記成什麼</th><th scope="col">狀態</th><th scope="col">這一筆的加扣分</th></tr></thead>
        <tbody>{model.rows.map(row => <tr key={row.opId} data-checkin-result-op={row.opId} data-group={row.result.group ?? undefined}>
          <th scope="row">{row.seat != null && <span className="ppt-checkin-result-detail__seat">{row.seat}</span>}{row.name}</th>
          <td>{model.remote && STATUSES[row.before] && <>
            <span className="ppt-checkin-result-detail__mark">{statusLabel(row.before)}</span> →
          </>}{' '}<span className="ppt-checkin-result-detail__mark">{statusLabel(row.mark)}</span></td>
          <td>
            <strong>{row.result.label}</strong>
            {row.result.note && <p>{row.result.note}</p>}
            {row.result.reason && <p>{row.result.reason}</p>}
            {row.result.state === 'conflict' && row.undo?.blocked?.now && <p>{row.undo.blocked.now}</p>}
            {!model.remote && <DetailAction row={row} model={model} identity={identity} fallback={fallback} />}
          </td>
          <td><RowPoints row={row} restored={model.restored || row.result.state === 'undone'} /></td>
        </tr>)}
          {round.skipped?.map(({ studentId, seat, name, reason }) => <tr key={studentId}>
            <th scope="row">{seat != null && <span className="ppt-checkin-result-detail__seat">{seat}</span>}{name}</th>
            <td>—</td>
            <td><strong>沒送出</strong><p>{reason}</p></td>
            <td>—</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </div>
}

function focusTask(taskId, page) {
  const task = [...(page?.querySelectorAll('[data-ppt-task]') ?? [])].find(card => card.dataset.pptTask === taskId)
  const target = task?.querySelector('.ppt-today-card__more') ?? page
  target?.focus({ preventScroll: true })
}

export default function CheckinResult({ result }) {
  const root = useRef(null)
  const footer = useRef(null)
  const expandButton = useRef(null)
  const dialogs = useDialogStack()
  const { model, visible, scope, setHidden } = result
  const open = visible
  const roundId = open ? model.round.roundId : null
  useEffect(() => closeCheckinResultDialogs, [scope, roundId])

  useLayoutEffect(() => {
    if (!open || !root.current || !footer.current) return undefined
    const node = root.current
    const bar = footer.current
    const column = node.closest('.ppt-work-col--plaza')
    function measure() {
      const rect = column.getBoundingClientRect()
      node.style.setProperty('--checkin-result-left', `${rect.left}px`)
      node.style.setProperty('--checkin-result-width', `${rect.width}px`)
      node.style.setProperty('--checkin-result-space', `${bar.offsetHeight + 16}px`)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(column)
    observer.observe(bar)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [open])

  if (!open) return null
  const identity = stage(scope, model.round)
  const fallback = () => expandButton.current
  const { buckets } = model
  const attention = buckets.attention ? `${buckets.attention} 筆需要處理` : null

  function showDetail(opener) {
    openDialog({
      title: '點收明細', size: 'M', key: 'checkin-result-detail',
      content: <Detail identity={identity} cache={result.cache} remoteOnly={model.remote} />, returnFocus: opener,
    })
  }

  return <div className="ppt-checkin-result-space" ref={root} data-dialog-open={dialogs.length > 0}>
    <section aria-label={model.restored ? '復原結果' : '點收結果'} className="ppt-checkin-result" ref={footer}>
      {model.restored ? <ResultSummary model={model} announce={dialogs.length === 0} /> :
        <div className="ppt-checkin-receipt" role={dialogs.length === 0 ? 'status' : undefined}>
          <div className="ppt-checkin-receipt__context">
            <span className="ppt-checkin-receipt__icon"><LineIcon name="ok" /></span>
            <p><strong>點收完成</strong><span title={model.round.title}>{model.round.title}</span></p>
          </div>
          <div className="ppt-checkin-receipt__counts">
            <span><b>{buckets.established}</b> 筆已成立</span>
            <span><b>{buckets.pending}</b> 筆待送</span>
            {model.remote && model.unconfirmed > 0 && <span><b>{model.unconfirmed}</b> 筆尚未確認</span>}
          </div>
        </div>}
      <div className="ppt-checkin-result__actions">
        <ResultButton buttonRef={expandButton} label={attention ? `展開逐筆，${attention}` : undefined}
          onClick={event => showDetail(event.currentTarget)}>
          <span className="ppt-checkin-result__action-label"><LineIcon name="chevD" />展開逐筆</span>
          {attention && <span className="ppt-checkin-result__attention">{attention}</span>}
        </ResultButton>
        {model.canOpenConfirm && <ResultButton className="ppt-button--caution" onClick={event => openConfirm(identity, event.currentTarget, { fallback })}>
          <span className="ppt-checkin-result__action-label"><LineIcon name="re" />復原這次點收</span>
        </ResultButton>}
        <ResultButton onClick={async event => {
          const page = event.currentTarget.closest('.ppt-page')
          if (await setHidden(true)) focusTask(model.round.taskId, page)
        }}>關掉</ResultButton>
      </div>
    </section>
  </div>
}

// Close a result dialog before changing class or leaving the work page.
function closeCheckinResultDialogs() {
  const stack = dialogStack.getStack()
  const index = stack.findIndex(entry => entry.key === 'checkin-result-detail' || entry.key === 'checkin-result-confirm')
  if (index !== -1) stack.slice(index).reverse().forEach(entry => closeDialog(entry.id))
}
