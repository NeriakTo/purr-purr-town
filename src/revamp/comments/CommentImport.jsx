import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { appStore } from '../app/app-store.js'
import { dialogStack } from '../app/dialog-stack.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { saveAssessmentType } from '../ops/comment-assessment.definitions.js'
import { queueSchoolCommentImport, readCommentData, subscribeDataChanged } from './comment-data.js'
import { inspectSchoolFile } from './comment-import-file.js'
import { planCommentImport } from './comment-import-plan.js'
import { importOperationResult } from './comment-import-results.js'
import './comment-import.css'

const failure = '沒有存進這台裝置'
const updated = '核對資料已有更新，請重新確認'
const emptySelection = new Set()
const display = value => value || '—'
const narrowQuery = '(max-width: 600px)'
const isNarrow = () => globalThis.matchMedia(narrowQuery).matches
function subscribeNarrow(listener) {
  const media = globalThis.matchMedia(narrowQuery)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

function destination(preview) {
  if (!preview?.semester) return null
  const [year, period] = preview.semester.split('-')
  return '寫進：' + preview.classroomName + '　' + year + '學年 第' + period + '學期'
}

function OperationResults({ operations, statuses }) {
  return <ul className="ppt-comment-import__result">
    {operations.map(operation => <li key={operation.op_id}>
      {operation.type === saveAssessmentType ? '行為與多元表現' : '評語／八字箴言'}：<span>
        {statuses[operation.op_id] ?? '待送'}
      </span>
    </li>)}
  </ul>
}

function ReviewRows({ rows, checked, toggle, busy, batch, statuses }) {
  return <table className="ppt-comment-import__table">
    <thead>
      <tr><th scope="col">座號</th><th scope="col">檔案裡的姓名</th><th scope="col">班上的姓名</th>
        <th scope="col">會更新的內容</th><th scope="col">狀態</th></tr>
    </thead>
    <tbody>{rows.map(row => {
      const operations = batch?.byStudent.get(row.studentId)
      const nameMode = row.nameMismatch ? 'compare' : row.className ? 'class' : 'file'
      return <tr key={row.line} data-name-mode={nameMode} data-row-issue={Boolean(row.error || operations)}>
        <td className="ppt-comment-import__seat">{display(row.seat)}</td>
        <td className="ppt-comment-import__file-name">
          <span className="ppt-comment-import__mobile-label">檔案：</span>{display(row.fileName)}
        </td>
        <td className="ppt-comment-import__class-name">
          <span className="ppt-comment-import__mobile-label">班上：</span>{display(row.className)}
        </td>
        <td className="ppt-comment-import__summary">{row.summary}</td>
        <td className="ppt-comment-import__row-status">
          {operations ? <OperationResults operations={operations} statuses={statuses} /> : row.error || row.status}
          {row.nameMismatch && row.status !== '不變' && !batch && <label className="ppt-comment-import__confirm">
            <input type="checkbox" checked={checked.has(row.line)} disabled={busy} onChange={() => toggle(row.line)} />
            確認是同一人
          </label>}
        </td>
      </tr>
    })}</tbody>
  </table>
}

function trackResults(db, scope, batch, receipts, setStatuses) {
  let reading = 0
  let listening = true
  function update() {
    const seq = ++reading
    void readCommentData(db, scope).then(data => {
      if (!listening || seq !== reading) return
      setStatuses(previous => Object.fromEntries(batch.operations.map(operation => {
        const id = operation.op_id
        const current = previous[id]
        return [id, ['成立', '拒收'].includes(current) ? current : importOperationResult(data, operation, receipts.get(id))]
      })))
    }, () => {})
  }
  const stop = subscribeDataChanged(update)
  update()
  return () => {
    listening = false
    stop()
  }
}

function indexOperations(operations) {
  const byStudent = new Map()
  for (const op of operations) {
    const id = op.payload.student_id
    const entries = byStudent.get(id) ?? []
    entries.push(op)
    byStudent.set(id, entries)
  }
  return { byStudent, operations }
}

export default function CommentImport({ file, db, scope, active, close, refresh }) {
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow)
  const reason = useClassWritePolicy(scope)?.reason
  const [selection, setSelection] = useState({ file })
  const [loaded, setLoaded] = useState(null)
  const [checked, setChecked] = useState(emptySelection)
  const [batch, setBatch] = useState(null)
  const [statuses, setStatuses] = useState({})
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const input = useRef(null)
  const submitting = useRef(false)
  const receipts = useRef(new Map())
  const review = loaded?.selection === selection ? loaded : null

  useEffect(() => {
    let listening = true
    async function load() {
      const result = await inspectSchoolFile(selection.file)
      if (!listening || !active()) return
      const data = result.error ? null : await readCommentData(db, scope).catch(() => null)
      if (listening && active()) setLoaded({ ...result, selection, data })
    }
    void load()
    return () => { listening = false }
  }, [active, db, scope, selection])

  useEffect(() => {
    const seen = receipts.current
    return getSyncRuntime()?.subscribeReceipt(event => {
      if (event.accountId !== scope.accountId || event.classId !== scope.classId) return
      if (event.type !== saveAssessmentType && event.type !== 'comment.save') return
      seen.set(event.op_id, '成立')
      setStatuses(previous => ({ ...previous, [event.op_id]: '成立' }))
    })
  }, [scope])

  useEffect(() => {
    if (!batch) return
    return trackResults(db, scope, batch, receipts.current, setStatuses)
  }, [batch, db, scope])

  const toggle = useCallback(line => setChecked(previous => {
    const next = new Set(previous)
    if (next.has(line)) next.delete(line)
    else next.add(line)
    return next
  }), [])
  const preview = useMemo(() => review?.rows && planCommentImport(review.rows, review.data, scope, checked),
    [review, scope, checked])
  const count = preview?.counts.writable ?? 0

  function replace(event) {
    const selected = event.currentTarget.files[0]
    event.currentTarget.value = ''
    if (!selected || reason || !active() || submitting.current) return
    setChecked(emptySelection)
    setLoaded(null)
    setNotice('')
    setBatch(null)
    setStatuses({})
    receipts.current.clear()
    setSelection({ file: selected })
  }

  async function write() {
    if (!count || reason || submitting.current || batch || !active()) return
    submitting.current = true
    setBusy(true)
    setNotice('')
    const controller = new AbortController()
    function check() { if (!active()) controller.abort() }
    const unsubscribe = [appStore.subscribe(check), dialogStack.subscribe(check)]
    try {
      const result = await queueSchoolCommentImport(db, scope, review.rows, checked, preview, active, controller.signal)
      if (!active()) return
      if (result.kind === 'created') {
        setBatch(indexOperations(result.operations))
      } else if (result.kind === 'stale') {
        const data = await refresh()
        if (!active()) return
        setLoaded({ ...review, data })
        setChecked(emptySelection)
        setNotice(updated)
      } else if (result.kind !== 'inactive') {
        setNotice(failure)
      }
    } catch {
      if (active()) setNotice(failure)
    } finally {
      unsubscribe.forEach(stop => stop())
      submitting.current = false
      if (active()) setBusy(false)
    }
  }

  const issue = reason || notice || review?.error || preview?.blocked
  const cancelButton = <button key="cancel" className="ppt-button" type="button" onClick={close}>取消</button>
  const writeButton = <button key="write" className="ppt-button ppt-button--primary" type="button"
    disabled={!count || busy || Boolean(batch || reason)} onClick={() => void write()}>
    {busy ? '寫入中' : '寫入 ' + count + ' 人'}
  </button>
  return <div className="ppt-comment-import" aria-busy={!review || busy}>
    <div className="ppt-comment-import__file">
      <p>檔案：{selection.file.name}</p>
      <input ref={input} type="file" hidden accept=".xlsx" onChange={replace} />
      <button className="ppt-button" type="button" disabled={busy || Boolean(reason)} onClick={() => input.current.click()}>重新選檔</button>
    </div>
    {preview?.semester && <p>{destination(preview)}</p>}
    {preview && !preview.blocked && <>
      <div className="ppt-comment-import__counts" role="status">
        <span>可寫入 {count} 人</span><span>姓名不同 {preview.counts.names} 人</span>
        <span>有問題 {preview.counts.problems} 列</span>
      </div>
      {preview.classMismatch && <p role="status">檔案的年級或班序與這個班不同</p>}
    </>}
    {issue && <p role="alert">{issue}</p>}
    <div className="ppt-comment-import__scroll" data-comment-import-scroll>
      {preview?.rows.length > 0 && <ReviewRows rows={preview.rows} checked={checked} toggle={toggle}
        busy={busy || Boolean(reason)} batch={batch} statuses={statuses} />}
    </div>
    <div className="ppt-comment-import__actions">
      {narrow ? [writeButton, cancelButton] : [cancelButton, writeButton]}
    </div>
  </div>
}
