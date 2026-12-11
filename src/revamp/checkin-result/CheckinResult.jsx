import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { useAppState, useDialogStack } from '../app/use-app.js'
import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { classWriteMessages } from '../data/class-write-policy.js'
import { STATUSES } from '../checkin/checkin-model.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { openVillagerPassport } from '../passport/open-passport.js'
import LineIcon from '../plaza/LineIcon.jsx'
import { openUndoBlocked } from '../undo-blocked/open-undo-blocked.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { confirmRemoteCheckinResult } from './result-actions.js'
import { buildCheckinResult, planResultConfirmation } from './result-model.js'
import { mergeLocalEvidence } from './round-evidence.js'
import { readCheckinHistory, readRemoteCheckinResult } from './result-storage.js'
import { useCheckinResult } from './use-checkin-result.js'
import './checkin-result.css'

const clockFormat = new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const numberFormat = new Intl.NumberFormat('zh-TW')
const statusLabel = mark => STATUSES[mark]?.[0] ?? mark
const points = amount => numberFormat.format(amount)
const stage = (scope, round, remoteSource) => ({ scope, roundId: round.roundId, taskId: round.taskId, remoteSource })
const sameRound = (result, identity) => result.scope === identity.scope &&
  result.model?.round.roundId === identity.roundId && result.model.round.taskId === identity.taskId
const emptyRounds = new Map()
const emptyCache = { subscribe: () => () => {}, getSnapshot: () => emptyRounds }
const readOnlyModel = policy => policy?.code ? { notCreated: true, writeCode: policy.code } : {}

function resultWriteReason(code, abandonCount) {
  if (abandonCount > 0 && code === 'CLASS_NOT_CREATED') return '這個班還沒建成，復原只會放棄還沒送出的'
  if (abandonCount > 0 && code === 'CLASS_ARCHIVED') return '這個班已封存，只能放棄還沒送出的'
  return classWriteMessages[code]
}

function summaryText(model) {
  const { buckets, restored } = model
  const counts = []
  if (restored) counts.push(`已復原 ${buckets.undone}`)
  if (restored && !model.remote) counts.push(`已放棄沒送出 ${buckets.abandoned}`)
  else counts.push(`已成立 ${buckets.established}`)
  counts.push(`待送 ${buckets.pending}`)
  if (buckets.attention) counts.push(`需要處理 ${buckets.attention}`)
  if (buckets.failed) counts.push(`${buckets.failed} 筆沒送成`)
  if (model.unconfirmed) counts.push(`${model.unconfirmed} 筆尚未確認`)
  return counts.join('、')
}

function useProjectedRemote(snapshot) {
  const { db, scope, dataVersion } = useAppState()
  const [read, setRead] = useState(null)
  useEffect(() => {
    if (!snapshot || !db || !scope) return undefined
    let live = true
    readRemoteCheckinResult(db, scope, snapshot).then(
      projected => { if (live) setRead({ scope, snapshot, projected }) },
      () => { if (live) setRead({ scope, snapshot, projected: null }) },
    )
    return () => { live = false }
  }, [db, scope, dataVersion, snapshot])
  return read?.scope === scope && read?.snapshot === snapshot ? read.projected : snapshot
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
  const isOpen = () => dialogStack.getStack().some(entry => entry.id === id)
  const close = () => {
    closeDialog(id)
    afterCloseFocus(opener, fallback)
  }
  const Body = identity.remoteSource ? RemoteConfirmBody : LocalConfirmBody
  id = openDialog({
    title: failed ? '沒有存進這台裝置' : '復原這次點收？',
    key: 'checkin-result-confirm', variant: 'compact', returnFocus: opener,
    onRequestClose: close,
    initialFocus: failed ? undefined : '.ppt-checkin-result-confirm__cancel',
    content: <Body identity={identity} retryId={retryId} failed={failed} close={close} isOpen={isOpen} onFailure={() => {
      if (!isOpen()) return
      closeDialog(id)
      openConfirm(identity, opener, { retryId, fallback, failed: true })
    }} />,
  })
  return id
}

function LocalConfirmBody(props) {
  const { identity } = props
  const result = useCheckinResult(identity.taskId, identity.roundId)
  return <ConfirmBody {...props} result={sameRound(result, identity) ? result : null} />
}

function RemoteConfirmBody({ identity, close, retryId, isOpen, ...props }) {
  const { remoteSource: source, scope, taskId, roundId } = identity
  const [result, setResult] = useState(null)
  const policy = useClassWritePolicy(scope)
  useEffect(() => {
    const controller = new AbortController()
    const isCurrent = () => !controller.signal.aborted && isOpen() && source.isCurrent()
    async function prepare() {
      const read = await source.refresh(controller.signal)
      if (!isCurrent()) return
      const snapshot = read.kind === 'round' && source.getSnapshot()
      if (!snapshot || snapshot.round.roundId !== roundId || snapshot.round.taskId !== taskId) return close()
      const projected = await readRemoteCheckinResult(source.db, scope, snapshot)
      if (!isCurrent()) return
      if (!projected) return close()
      const model = buildCheckinResult(projected.round, { ...projected, remote: true })
      if (!planResultConfirmation(model, retryId).restore.length) return close()
      setResult({ model, confirm: async plan => {
        const response = await confirmRemoteCheckinResult(scope, source, { taskId, roundId, plan, isCurrent }, getSyncRuntime())
        if (response === 'updated') appStore.notifyDataChanged()
        if (response === 'stale' && isOpen()) close()
        return response
      } })
    }
    void prepare().catch(() => { if (isCurrent()) close() })
    return () => controller.abort()
  }, [close, isOpen, retryId, roundId, scope, source, taskId])
  const guarded = result && policy?.code
    ? { ...result, model: buildCheckinResult(result.model.round, { ...readOnlyModel(policy), remote: true }) }
    : result
  return <ConfirmBody {...props} identity={identity} retryId={retryId} close={close} result={guarded} />
}

function ConfirmBody({ identity, retryId, failed, close, onFailure, result }) {
  const busy = useRef(false)
  const [saving, setSaving] = useState(false)
  const ready = Boolean(result)
  const cancel = useRef(null)
  useLayoutEffect(() => {
    const button = cancel.current
    const dialog = button?.closest('[data-ppt-dialog]')
    if (ready && !failed && dialog && document.activeElement === dialog) {
      button.focus({ preventScroll: true })
    }
  }, [ready, failed])
  if (!ready && !identity.remoteSource) return null
  const plan = ready ? planResultConfirmation(result.model, retryId) : null
  const canConfirm = !saving && Boolean(plan && (plan.restore.length || plan.abandon.length))
  const writeReason = resultWriteReason(result?.model.writeCode, plan?.abandon.length)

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

  if (failed && ready) return <div className="ppt-checkin-result-confirm">
    <p className="ppt-checkin-result-confirm__error">這次的復原沒有存進這台裝置，一筆都沒有復原</p>
    <p>明細與村民卡都沒有改，可以再試一次</p>
    {writeReason && <p role="status">{writeReason}</p>}
    <NestedActions>
      <NestedButton onClick={close}>關掉</NestedButton>
      <NestedButton className="ppt-button--danger" disabled={!canConfirm} onClick={confirm}>再試一次</NestedButton>
    </NestedActions>
  </div>

  return <div className="ppt-checkin-result-confirm">
    {writeReason && <p role="status">{writeReason}</p>}
    {plan && <><ul role="list">
      <li>已成立的 {plan.restore.length} 筆各送一筆復原。</li>
      {!identity.remoteSource && <li>還沒送出的 {plan.abandon.length} 筆放棄。</li>}
      {!identity.remoteSource && <li>{plan.uncommitted.length} 筆沒有成立，不用復原。</li>}
    </ul>
    <p><strong>復原之後不能再取消，要重收請再點收一次。</strong></p></>}
    <NestedActions>
      <ResultButton buttonRef={cancel} className="ppt-checkin-result-confirm__cancel ppt-look-btn" onClick={close}>取消</ResultButton>
      <NestedButton className="ppt-button--danger ppt-look-btn ppt-look-btn--danger-solid" disabled={!canConfirm} onClick={confirm}>確認復原</NestedButton>
    </NestedActions>
  </div>
}

async function readBlocked(identity, row) {
  if (!row.undo.receipt) return row.undo.blocked
  const { db } = appStore.getState()
  const remote = identity.remoteSource?.getSnapshot()
  const snapshot = await (identity.remoteSource ?
    (remote && readRemoteCheckinResult(db, identity.scope, remote).catch(() => null)) :
    readCheckinHistory(db, identity.scope, identity).catch(() => null))
  if (snapshot?.round.roundId !== identity.roundId || snapshot.round.taskId !== identity.taskId ||
      (identity.remoteSource && !identity.remoteSource.isCurrent())) return null
  const current = snapshot.round.rows.find(item => item.opId === row.opId)
  return current?.undo?.opId === row.undo.opId ? current.undo.blocked : null
}

function DetailAction({ row, model, identity, fallback }) {
  const path = row.result.path
  const action = {
    blocked: '怎麼處理', retry: '再復原一次', restore: '去改在學',
  }[path]
  if (!action) return null

  async function activate(opener) {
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
  const result = useCheckinResult(identity.taskId, identity.roundId, !remoteOnly)
  const { scope, syncInputs } = useAppState()
  const policy = useClassWritePolicy(identity.scope)
  const rounds = useSyncExternalStore(cache.subscribe, cache.getSnapshot, emptyCache.getSnapshot)
  const heading = useRef(null)
  const remote = rounds.get(identity.roundId)
  const projected = useProjectedRemote(remoteOnly ? remote : null)
  if (scope !== identity.scope) return null
  const local = !remoteOnly && sameRound(result, identity) ? result.snapshot : null
  const snapshot = remoteOnly ? projected : mergeLocalEvidence(local, remote)
  if (!snapshot) return null
  const model = buildCheckinResult(snapshot.round, { ...snapshot, ...readOnlyModel(policy), offline: syncInputs.offline, remote: remoteOnly })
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
            {(!model.remote || row.undo) && <DetailAction row={row} model={model} identity={identity} fallback={fallback} />}
          </td>
          <td><RowPoints row={row} restored={(!model.remote && model.restored) ||
            ['undone', 'undo-pending'].includes(row.result.state)} /></td>
        </tr>)}
          {round.skipped?.map(({ studentId, seat, name, reason }) => <tr key={studentId}>
            <th scope="row">{seat != null && <span className="ppt-checkin-result-detail__seat">{seat}</span>}{name}</th>
            <td>—</td>
            <td><strong>沒送出</strong><p>{reason === '學生點收待確認' ? '資料已更新' : reason}</p></td>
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
  const { visible, scope, setHidden, remoteSource } = result
  const { syncInputs } = useAppState()
  const policy = useClassWritePolicy(scope)
  const projected = useProjectedRemote(remoteSource ? result.snapshot : null)
  const model = projected ? buildCheckinResult(projected.round, { ...projected, ...readOnlyModel(policy), remote: true, offline: syncInputs.offline })
    : result.model
  const open = visible
  const roundId = open ? model.round.roundId : null
  const remote = Boolean(remoteSource)
  useEffect(() => closeCheckinResultDialogs, [scope, roundId, remote])

  useLayoutEffect(() => {
    if (!open || !root.current || !footer.current) return undefined
    const node = root.current
    const bar = footer.current
    const column = node.closest('.ppt-work-col--plaza')
    const shell = column.closest('.ppt-shell')
    const viewport = document.documentElement
    function measure() {
      const rect = column.getBoundingClientRect()
      node.style.setProperty('--checkin-result-left', `${rect.left}px`)
      node.style.setProperty('--checkin-result-width', `${rect.width}px`)
      viewport.style.setProperty('--checkin-result-space', shell.clientWidth < 1024 ? `${bar.offsetHeight + 16}px` : '0px')
    }
    const observer = new ResizeObserver(measure)
    observer.observe(column)
    observer.observe(bar)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      viewport.style.removeProperty('--checkin-result-space')
    }
  }, [open])

  if (!open) return null
  const identity = stage(scope, model.round, remoteSource)
  const fallback = () => expandButton.current
  const { buckets } = model
  const attention = buckets.attention ? `${buckets.attention} 筆需要處理` : null
  const writeReason = resultWriteReason(model.writeCode, model.canOpenConfirm && model.confirmation.abandon)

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
            <span className="ppt-look-pill ppt-look-pill--mint"><b>{buckets.established}</b> 筆已成立</span>
            <span className="ppt-look-pill ppt-look-pill--sky"><b>{buckets.pending}</b> 筆待送</span>
            {buckets.failed > 0 && <span className="ppt-look-pill ppt-look-pill--pink"><b>{buckets.failed}</b> 筆沒送成</span>}
            {model.unconfirmed > 0 && <span className="ppt-look-pill ppt-look-pill--gray"><b>{model.unconfirmed}</b> 筆尚未確認</span>}
          </div>
        </div>}
      {writeReason && <div className="ppt-checkin-result__summary"><p>{writeReason}</p></div>}
      <div className="ppt-checkin-result__actions">
        <ResultButton className="ppt-look-btn" buttonRef={expandButton} label={attention ? `展開逐筆，${attention}` : undefined}
          onClick={event => showDetail(event.currentTarget)}>
          <span className="ppt-checkin-result__action-label"><LineIcon name="chevD" />展開逐筆</span>
          {attention && <span className="ppt-checkin-result__attention">{attention}</span>}
        </ResultButton>
        {model.canOpenConfirm && <ResultButton className="ppt-button--caution ppt-look-btn ppt-look-btn--danger" onClick={event => openConfirm(identity, event.currentTarget, { fallback })}>
          <span className="ppt-checkin-result__action-label"><LineIcon name="re" />復原這次點收</span>
        </ResultButton>}
        <ResultButton className="ppt-look-btn" onClick={async event => {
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
