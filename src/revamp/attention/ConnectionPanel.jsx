import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useContext, useEffect, useRef, useState } from 'react'
import { useAppState } from '../app/use-app.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { runStorageTransaction, writeClassDataInTransaction } from '../storage/queue-storage.js'
import { TASK_EDIT_LABELS } from '../today/edit-task.js'
import { shownDate } from '../ui/date-text.js'
import { activeConnection, canRestore, decideConnection } from './connection-actions.js'
import { ConnectionSnapshot } from './connection-context.js'
import { actorTime, attentionSections, lineOf, pendingStatus, rowOf, statusText, timeText } from './connection-model.js'
import { connectionUndoEvidence, showConnectionUndo } from './connection-undo.js'
import RelayPassDialog from './RelayPassDialog.jsx'
import './sync-notices.css'

function Action({ children, ...props }) {
  return <button type="button" className="ppt-button" {...props}>{children}</button>
}

function ReloginAction({ offline, relogin }) {
  return <>
    <Action disabled={offline} title={offline ? '離線時登入不了' : undefined}
      onClick={event => relogin(event.currentTarget)}>重新登入</Action>
    {offline && <span>連線後可以重新登入</span>}
  </>
}

function Diagnostic({ operation }) {
  return <details className="ppt-connection__diagnostic">
    <summary>給維護者的回報碼</summary>
    <p>回報碼 {operation.op_id}，請截圖或抄下來傳給維護者</p>
  </details>
}

function ClearClassGuidance({ connection }) {
  const info = connection.entities.class?.find(row => row.value?.name)?.value
  const name = info?.alias || info?.name
  return <>
    {name && <p>要移除這台裝置上的資料，請到{name}的「一般設定」選「清除此班級本地資料」</p>}
    <p>已離開班級時，可從「選擇村莊」清除</p>
  </>
}

function QueueTable({ summary, decide, busy, relogin, openPass }) {
  const { connection, offline } = summary
  const head = connection.operations[0]
  const hasReloginRow = connection.operations.some(operation => pendingStatus(operation, summary).relogin)
  return <>
    {summary.login && !hasReloginRow && <ReloginAction offline={offline} relogin={relogin} />}
    <table className="ppt-connection__queue">
      <thead><tr><th scope="col">學生</th><th scope="col">作業或動作</th><th scope="col">建立時間</th><th scope="col">狀態</th></tr></thead>
      <tbody>
        {connection.operations.map(operation => {
          const id = operation.op_id
          const status = pendingStatus(operation, summary)
          const line = lineOf(connection, operation, operation.lastCode)
          const blocked = operation === head && summary.stuck > 0
          const cancelling = operation.status === 'cancelling'
          return <tr key={id}>
            <td>{line.subject}</td><td>{line.action}</td>
            <td>{line.created && <time dateTime={new Date(operation.createdAt).toISOString()}>{line.created}</time>}</td>
            <td>
              {status.lookup ? <Action disabled={offline || busy.has(id)}
                onClick={() => decide({ action: 'lookup', operation, offline })}>{status.text}</Action> : <span>{status.text}</span>}
              {status.detail && <p>{status.detail}</p>}
              {operation.cancelCode === 'CLASS_FORBIDDEN' && <ClearClassGuidance connection={connection} />}
              {blocked && <p>卡在這裡{summary.wait > 0 && <>，後面還有 {summary.wait} 筆在等它</>}</p>}
              {status.relogin && <ReloginAction offline={offline} relogin={relogin} />}
              {status.relayPass && <Action onClick={event => openPass(event.currentTarget)}>輸入通行碼</Action>}
              {status.retryPaused && blocked && <Action disabled={offline || busy.has(id)}
                onClick={() => decide({ action: 'retry', operation })}>再試一次</Action>}
              {(!cancelling || status.retryCancellation) && <Action disabled={busy.has(id) || (cancelling && offline)}
                onClick={() => decide({ action: 'cancel', operation })}>{blocked && !status.forbidden ? '放棄這一筆' : '放棄'}</Action>}
              {status.diagnostic && <Diagnostic operation={operation} />}
            </td>
          </tr>
        })}
      </tbody>
    </table>
  </>
}

function CancellationResults({ connection, decide, busy, writeReason }) {
  if (!connection.results.length) return null
  return <section>
    <h3>放棄的結果</h3>
    {connection.results.map(record => {
      const line = lineOf(connection, record.operation, record.code)
      return <article className="ppt-delivery-details" key={record.op_id}>
        <p>{line.subject} · {line.action}</p>
        <p>{record.receipt?.status === 'held' ? '已轉待確認' : '這一筆其實已經送到並成立'}</p>
        {record.undoReceipt?.status === 'committed' && <p>復原操作 <span>已同步</span></p>}
        {record.undoReceipt?.status === 'held' && <p>已轉待確認</p>}
        {record.undoOpId && connection.operations.some(operation => operation.op_id === record.undoOpId) && <p>待送</p>}
        {canRestore(record) && <Action disabled={busy.has(record.op_id) || Boolean(writeReason)}
          onClick={() => decide({ action: 'undo', record })}>復原</Action>}
        {canRestore(record) && writeReason && <p role="status">{writeReason}</p>}
      </article>
    })}
  </section>
}

function Conflict({ connection, group }) {
  const { latest, members, count } = group
  const current = latest.current
  const intended = statusText(latest.operation.payload.status)
  const actual = statusText(current?.value?.status)
  const actor = actorTime(current)
  if (!intended || !actual) return null
  return <>
    {latest.operation.reappliedAttention
      ? <p>又衝突：現在是{actual}{actor && <>，{actor} 改的</>}</p>
      : <p>衝突：你要改成{intended}，但{actor && <> {actor} 已改成</>}{actor ? actual : <>現在是{actual}</>}</p>}
    {count > 1 && <>
      <p>連做的 {count} 筆：{members.map(record => {
        const status = statusText(record.operation.payload?.status)
        return status ?? lineOf(connection, record.operation, record.code).action
      }).join('、')}</p>
      <p>{count} 筆一起被拒絕：現在是{actual}，一次決定</p>
    </>}
  </>
}

function TaskEditConflict({ record, accountId }) {
  const { value, actor, committed_at } = record.current
  const name = (typeof actor?.name === 'string' && actor.name.trim() && actor.name !== actor.id && actor.name) ||
    (actor?.kind === 'teacher' && (actor.id === accountId ? '你自己' : '老師'))
  const time = timeText(committed_at)
  const payload = record.operation.payload
  const fields = Object.entries(TASK_EDIT_LABELS).filter(([key]) => Object.hasOwn(payload, key))
  function fieldText(key, field) {
    if (field == null || field === '') return '空白'
    return key === 'due_on' ? shownDate(field) : field
  }
  return <>
    <table className="ppt-connection__queue">
      <thead><tr><td /><th scope="col">這次想改</th><th scope="col">目前值</th></tr></thead>
      <tbody>{fields.map(([key, label]) => <tr key={key}>
        <th scope="row">{label}</th><td>{fieldText(key, payload[key])}</td><td>{fieldText(key, value[key])}</td>
      </tr>)}</tbody>
    </table>
    {name && <p><span>修改人</span> <span>{name}</span></p>}
    {time && <p><span>時間</span> <time dateTime={committed_at}>{time}</time></p>}
  </>
}

function useTaskConflictRead(connection, db, scope) {
  const requested = useRef(new Set())
  useEffect(() => {
    if (!connection || !activeConnection(db, scope)) return
    const pending = connection.groups.map(group => group.latest).filter(record => {
      if (record.operation.type !== 'task.update' || record.code !== 'STALE_STATE' || requested.current.has(record.op_id)) return false
      const task = rowOf(connection, 'task', 'task_id', record.operation.payload.task_id)
      return (task?.rev ?? 0) < record.current?.rev
    })
    if (!pending.length) return
    for (const record of pending) requested.current.add(record.op_id)
    void runStorageTransaction(db, ['localLogin', 'classState'], 'readonly', tx =>
      writeClassDataInTransaction(tx, scope, () => {
        if (activeConnection(db, scope)) getSyncRuntime()?.requestRead(scope)
      })).catch(() => {})
  }, [connection, db, scope])
}

function ClassStatusConflict({ record }) {
  const command = record.operation.payload.status === 'archived' ? '封存這個班' : '取消封存'
  const current = record.current ?? record.receipt?.current
  const actual = current?.value?.status
  return <>
    <p>{command} · {record.operation.expect?.rev}</p>
    {(actual === 'active' || actual === 'archived') &&
      <p>{actual === 'archived' ? '已封存' : '取消封存'} · {current.rev}</p>}
  </>
}

function AttentionRow({ connection, item, decide, busy, offline, scope, db }) {
  const { group, line, programmerError } = item
  const { latest: record, members, actions } = group
  const writeReason = useClassWritePolicy(scope)?.reason
  const reapply = actions.includes('reapply')
  const discard = reapply || (record.operation.type === 'seating.save' && record.code === 'STALE_STATE')
  const retryCancellation = actions.includes('retry_cancellation')
  const undo = record.code === 'UNDO_CONFLICT' && connectionUndoEvidence(connection, record)
  const className = connection.entities.class?.find(row => row.value?.name)?.value.name
  const disabled = members.some(member => busy.has(member.op_id))
  return <article className="ppt-delivery-details">
    <p>{line.subject} · {line.action}</p>
    <p>{retryCancellation ? (className ? `這一筆屬於${className}，再試放棄要連線` : line.reason)
        : programmerError ? (record.operation.cancelSource
          ? '程式問題：放棄的回覆是程式錯誤，內容保留' : '程式問題：這一筆送不出去，請回報維護者')
        : record.retriedCancellation ? `再試放棄被拒絕：${line.reason}，這一筆沒有成立` : item.seatRejection ?? line.reason}</p>
    {record.reason === 'CANCEL_CLASS_FORBIDDEN' && <ClearClassGuidance connection={connection} />}
    {reapply && (record.operation.type === 'task.update'
      ? <TaskEditConflict record={record} accountId={scope.accountId} />
      : <Conflict connection={connection} group={group} />)}
    {record.operation.type === 'class.set_status' && record.code === 'STALE_STATE' && <ClassStatusConflict record={record} />}
    {reapply && writeReason && <p role="status">{writeReason}</p>}
    {programmerError && <Diagnostic operation={record.operation} />}
    <div className="ppt-connection__actions">
      {reapply && <Action disabled={disabled || Boolean(writeReason)} onClick={() => decide({ action: 'reapply', members })}>仍要改</Action>}
      {undo && <Action
        onClick={event => showConnectionUndo(db, scope, undo, event.currentTarget)}>這一筆撤不了</Action>}
      {retryCancellation ? <Action disabled={offline || disabled}
          onClick={() => decide({ action: 'retryCancellation', record, offline })}>再試放棄</Action>
        : <Action disabled={disabled} onClick={() => decide({ action: 'acknowledge', members })}>{discard ? '不改了' : '知道了'}</Action>}
    </div>
  </article>
}

function AttentionList({ summary, ...actions }) {
  const { connection, offline, issues } = summary
  if (!issues) return null
  const { standalone, sections } = attentionSections(connection)
  const render = item => <AttentionRow key={item.group.latest.op_id} item={item} connection={connection} offline={offline} {...actions} />
  return <section>
    <h3 tabIndex={-1}>需要處理 {issues} 則</h3>
    {standalone.map(render)}
    {sections.map(({ title, items }, index) => {
      const eligible = items.filter(item => item.batchable)
      const members = eligible.flatMap(item => item.group.members)
      return <section key={index}>
        {items.length > 1 && <h4>{title}，共 {items.length} 則</h4>}
        {items.map(render)}
        {eligible.length > 1 && <Action title={`只移除這一種原因的 ${eligible.length} 則`}
          disabled={members.some(member => actions.busy.has(member.op_id))}
          onClick={() => actions.decide({ action: 'acknowledge', members })}>全部知道了</Action>}
      </section>
    })}
  </section>
}

function routeText(summary) {
  if (summary.offline) return '離線中，連線後自動送出'
  if (summary.connection.route === 'direct') return '連線中，走直連'
  if (summary.connection.route === 'gas') return '連線中，走備援（直連不通）'
  return '連線中'
}

export default function ConnectionPanel({ db, scope }) {
  const summary = useContext(ConnectionSnapshot)
  const { reloginAction } = useAppState()
  const { reason: writeReason } = useClassWritePolicy(scope) ?? {}
  const activeDecisions = useRef(new Set())
  const [busy, setBusy] = useState(new Set())
  const [error, setError] = useState(false)
  useTaskConflictRead(summary?.connection, db, scope)
  if (summary === undefined || !activeConnection(db, scope)) return <p role="status">載入中</p>
  if (!summary?.connection) return <p role="status">目前無法讀取連線與待送</p>

  async function decide(decision) {
    const ids = decision.members?.map(record => record.op_id) ?? [decision.record?.op_id ?? decision.operation.op_id]
    const pending = activeDecisions.current
    if (ids.some(id => pending.has(id))) return
    ids.forEach(id => pending.add(id))
    setBusy(new Set(pending))
    setError(false)
    try {
      if (!await decideConnection(db, scope, decision) && activeConnection(db, scope)) setError(true)
    } catch {
      if (activeConnection(db, scope)) setError(true)
    } finally {
      ids.forEach(id => pending.delete(id))
      if (activeConnection(db, scope)) setBusy(new Set(pending))
    }
  }

  function openPass(opener) {
    openNestedDialog({ title: '輸入通行碼', returnFocus: opener, content: ({ close }) =>
      <RelayPassDialog close={close} save={async pass => {
        if (!activeConnection(db, scope)) return false
        const outcome = await getSyncRuntime()?.saveRelayPass(pass)
        return outcome === true && activeConnection(db, scope)
      }} /> })
  }

  return <div className="ppt-connection">
    <p>{routeText(summary)}｜待送 {summary.q} 筆{summary.stuck > 0 && <>，卡住 {summary.stuck} 筆</>}｜需要處理 {summary.issues} 則</p>
    {summary.connection.otherAccounts > 0 &&
      <p>有 {summary.connection.otherAccounts} 筆是另一個帳號留下的，換回那個帳號才會送出</p>}
    {error && <p role="alert">未完成，請再試一次</p>}
    <QueueTable summary={summary} decide={decide} busy={busy} relogin={reloginAction} openPass={openPass} />
    <CancellationResults connection={summary.connection} decide={decide} busy={busy} writeReason={writeReason} />
    <AttentionList summary={summary} decide={decide} busy={busy} db={db} scope={scope} />
  </div>
}
