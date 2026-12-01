import { useCallback, useEffect, useRef, useState } from 'react'
import Avatar from '../avatar/Avatar.jsx'
import { dialogStack } from '../app/dialog-stack.js'
import { notifyDataChanged } from '../app/data-access.js'
import { deleteNeedsAttention } from '../storage/queue-storage.js'
import { buildComments, commentFields, conflictMessage, hasCommentText } from './comment-model.js'
import { activeCommentClass, queueComment, readCommentData, subscribeDataChanged, watchCommentClass } from './comment-data.js'
import { exportComments } from './comment-export.js'
import { openCommentConflict } from './open-comment-conflict.js'
import CommentFields from './CommentFields.jsx'
import './comments.css'

const localFailure = '沒有存進這台裝置'
const termLabel = semester => {
  const [year, period] = semester.split('-')
  return year + '學年 第' + period + '學期'
}

function rowStatus(person, attention) {
  const { projected } = person
  if (attention.length) return conflictMessage(attention.at(-1).code)
  if (projected.suggestion) return '有建議稿'
  if (projected.generation_status === 'generating') return '生成中'
  if (person.projectedRow?.pendingOperations?.length) return '待送'
  if (person.completed) return '已完成'
  if (projected.comment_locked || projected.motto_locked) return '已鎖定'
  return hasCommentText(projected.observation) ? '' : '未填'
}

const rowKey = (person, semester) => ({ student_id: person.id, semester })
const sameKey = (payload, person, semester) => payload.student_id === person.id && payload.semester === semester
const locks = ({ comment_locked, motto_locked }) => ({ comment_locked: Boolean(comment_locked), motto_locked: Boolean(motto_locked) })

export default function Comments({ db, scope, parent, registerSave }) {
  const [data, setData] = useState()
  const [selected, setSelected] = useState()
  const [expanded, setExpanded] = useState(null)
  const [drafts, setDrafts] = useState({})
  const [errors, setErrors] = useState({})
  const [notice, setNotice] = useState('')
  const readNumber = useRef(0)
  const nextWrite = useRef(Promise.resolve())
  const draftRef = useRef({})
  const focused = useRef({})
  const host = useRef(null)
  const active = useCallback(() => activeCommentClass(db, scope) &&
    dialogStack.getStack().some(entry => entry.id === parent()), [db, scope, parent])
  const refresh = useCallback(async () => {
    const version = ++readNumber.current
    try {
      const current = await readCommentData(db, scope)
      if (active() && version === readNumber.current) setData(current)
      return current
    } catch {
      if (active() && version === readNumber.current) setData(null)
      return null
    }
  }, [active, db, scope])

  useEffect(() => watchCommentClass(db, scope, parent), [db, scope, parent])
  useEffect(() => {
    const stop = subscribeDataChanged(() => { void refresh() })
    void Promise.resolve().then(refresh)
    return stop
  }, [refresh])

  const model = data && buildComments({ ...data, semester: selected })
  const person = model?.students.find(student => student.id === expanded)
  const semester = model?.semester
  const setEditable = (field, draft) => {
    const next = { ...draftRef.current }
    if (draft) next[field] = draft
    else delete next[field]
    draftRef.current = next
    setDrafts(next)
  }
  const setError = (field, message) => setErrors(previous => ({ ...previous, [field]: message }))
  const capture = field => {
    if (!person?.expect) return
    focused.current[field] = { person, semester, expect: person.expect, base: person.projected[field] ?? '' }
  }
  const change = (field, value) => {
    if (!person?.expect || data.state.notCreated) return
    const original = draftRef.current[field] ?? focused.current[field] ??
      { person, semester, expect: person.expect, base: person.projected[field] ?? '' }
    setEditable(field, value === original.base ? null : { ...original, value })
    setError(field, '')
  }

  const queue = (type, input, replacement) => queueComment(db, scope, type, input, active, replacement)

  const save = useCallback(field => {
    const write = nextWrite.current.then(async () => {
      delete focused.current[field]
      const draft = draftRef.current[field]
      if (!draft) return true
      if (!active()) return false
      let queued
      try {
        queued = await queueComment(db, scope, 'comment.save', {
          ...rowKey(draft.person, draft.semester), [field]: draft.value, expect: draft.expect,
        }, active)
      } catch {
        queued = null
      }
      if (!active()) return false
      if (!queued) {
        setError(field, localFailure)
        return false
      }
      // 同一批本機操作以錄到的前置版串接，外來更新仍交由原版本拒收。
      const updated = { ...draftRef.current }
      for (const other of commentFields) {
        const item = updated[other]
        if (item?.person.id === draft.person.id && item.semester === draft.semester &&
            JSON.stringify(item.expect) === JSON.stringify(draft.expect)) {
          updated[other] = { ...item, expect: { after_op: queued.op_id } }
        }
      }
      if (updated[field]?.value === draft.value) delete updated[field]
      draftRef.current = updated
      setDrafts(updated)
      setError(field, '')
      await refresh()
      return true
    })
    nextWrite.current = write
    return write
  }, [active, db, refresh, scope])

  const saveAll = useCallback(async () => {
    for (const field of commentFields) {
      if (!await save(field)) return false
    }
    return active()
  }, [active, save])

  useEffect(() => { registerSave(saveAll) }, [registerSave, saveAll])

  async function switchView(run) {
    if (!await saveAll() || !active()) return
    focused.current = {}
    setErrors({})
    setNotice('')
    run()
  }

  async function lock(field, value) {
    if (!await saveAll() || !person || !active()) return
    const latest = await refresh()
    const current = latest && buildComments({ ...latest, semester }).students.find(student => student.id === person.id)
    if (!current?.expect || latest.state.notCreated) return
    const queued = await queue('comment.set_lock', {
      ...rowKey(person, semester), ...locks(current.projected), [field + '_locked']: value, expect: current.expect,
    }).catch(() => null)
    if (active() && !queued) setError(field, localFailure)
    if (queued) await refresh()
  }

  async function issueAction(entry, retry) {
    if (!active()) return false
    if (!retry) {
      try {
        await deleteNeedsAttention(db, scope, entry.operation.op_id)
        notifyDataChanged()
        return true
      } catch {
        return false
      }
    }
    if (!await saveAll()) return false
    const latest = await refresh()
    const current = latest && buildComments({ ...latest, semester }).students.find(student =>
      sameKey(entry.operation.payload, student, semester))
    if (!active() || !current?.expect || latest.state.notCreated) return false
    const { operation } = entry
    if (commentFields.some(field => Object.hasOwn(operation.payload, field) && current.projected[field + '_locked'])) return false
    return Boolean(await queue(operation.type, { ...operation.payload, expect: current.expect }, operation.op_id).catch(() => null))
  }

  async function download() {
    if (!model) return
    try {
      await exportComments({ classroomName: data.classroomName, semester, students: model.students, downloadHost: host.current })
    } catch {
      if (active()) setNotice('匯出失敗，請再試')
    }
  }

  if (!model) return data === null ? <div className="ppt-comments__message">
    <p role="alert">讀取評語失敗</p><button className="ppt-button" type="button" onClick={() => void refresh()}>再試一次</button>
  </div> : null

  const issues = data.attention.filter(({ operation }) => operation.payload.semester === semester)
  return <div className="ppt-comments" ref={host}>
    <div className="ppt-comments__toolbar">
      <label>學期<select value={semester} onChange={event => {
        const value = event.target.value
        event.target.value = semester
        void switchView(() => { setSelected(value); setExpanded(null) })
      }}>
        {model.semesters.map(term => <option key={term} value={term}>{termLabel(term)}</option>)}
      </select></label>
      <button type="button" className="ppt-button" onClick={() => void download()}>匯出</button>
    </div>
    <div className="ppt-comments__stats">
      <span>已完成 {model.completed}/{model.students.length}</span><span>已填紀錄 {model.noted}</span><span>已鎖定 {model.locked}</span>
    </div>
    {data.state.notCreated && <p role="status">這個班沒有建成，不能再記</p>}
    {notice && <p role="alert">{notice}</p>}
    {issues.map(entry => {
      const student = model.students.find(item => sameKey(entry.operation.payload, item, semester))
      return <button key={entry.operation.op_id} className="ppt-button ppt-comments__issue" type="button" onClick={event =>
        openCommentConflict({ entry, person: student, parent: parent(), returnFocus: event.currentTarget,
          retry: () => issueAction(entry, true), discard: () => issueAction(entry, false) })}>要處理 {issues.length}</button>
    })}
    <div className="ppt-comments__scroll" data-comments-scroll>
      {model.students.length === 0 && <p>尚無學生資料</p>}
      {model.students.map(student => {
        const open = student === person
        const status = rowStatus(student, issues.filter(({ operation }) => sameKey(operation.payload, student, semester)))
        const pendingFields = new Set(data.queued.filter(op => op.type === 'comment.save' && sameKey(op.payload, student, semester))
          .flatMap(op => commentFields.filter(field => Object.hasOwn(op.payload, field))))
        return <section key={student.id} className="ppt-comments__student">
          <button type="button" className="ppt-comments__person" aria-expanded={open}
            onClick={() => void switchView(() => setExpanded(open ? null : student.id))}>
            <Avatar value={student.avatar} size={32} />
            <span className="ppt-comments__name">{student.seat != null && <span>{student.seat} </span>}{student.name}</span>
            <span className="ppt-comments__preview">{student.projected.observation}</span>
            {status && <span className="ppt-comments__status">{status}</span>}
            <span aria-hidden="true">{open ? '▴' : '▾'}</span>
          </button>
          {open && <CommentFields key={student.id + semester} person={{ ...student, pendingFields }} drafts={drafts}
            disabled={!student.expect || data.state.notCreated} errors={errors} change={change} capture={capture} save={save} lock={lock} />}
        </section>
      })}
    </div>
  </div>
}
