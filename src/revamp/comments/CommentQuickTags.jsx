import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { closeDialog, openDialog } from '../app/dialog-stack.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { commentTagSubjects, tagsForSubject } from './comment-quick-tags.js'
import { publishCommentChange } from './comment-data.js'
import { queueQuickTags } from './comment-quick-tags-storage.js'

const invalid = '標籤內容無法使用'
const stale = '標籤已更新，請重新確認'

export default function CommentQuickTags({ observation, disabled, apply, controls }) {
  const { db, scope, parent, data, readError, refresh, demo } = controls
  const [subject, setSubject] = useState(commentTagSubjects[0][0])
  const [editing, setEditing] = useState(false)
  const [input, setInput] = useState('')
  const [message, setMessage] = useState('')
  const [dismissed, setDismissed] = useState()
  const [busy, setBusy] = useState(false)
  const [focusFinish, setFocusFinish] = useState(false)
  const confirm = useRef(null)
  const live = useRef(false)
  const editButton = useRef(null)
  const id = useId()
  const row = demo ? undefined : data?.subjects[subject]
  const tags = tagsForSubject(subject, row?.tags)
  const canEdit = !demo && data?.known && row && !row.blocked
  const showReadError = !demo && readError
  const issue = row?.issue
  const error = message || (issue && issue.id !== dismissed &&
    (issue.code === 'STALE_STATE' ? stale : '快速標籤未儲存'))

  const active = () => live.current && controls.active()
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      if (confirm.current) closeDialog(confirm.current)
    }
  }, [])

  useLayoutEffect(() => {
    if (focusFinish) editButton.current?.focus()
  }, [focusFinish])

  async function submit(next, basis, { clear = false } = {}) {
    if (!active() || busy) return false
    setBusy(true)
    setMessage('')
    setDismissed(issue?.id)
    try {
      const result = await queueQuickTags(db, scope, subject, next, basis, active)
      if (!active()) return false
      if (result.kind === 'created') publishCommentChange()
      if (result.kind === 'created' || result.kind === 'unchanged') {
        if (clear) setInput('')
        return result.kind === 'created'
      }
      if (result.kind === 'stale' || result.kind === 'unavailable') {
        await refresh()
        if (active()) setMessage(stale)
      } else if (result.kind === 'invalid_input' || result.kind === 'payload_too_large') {
        setMessage(invalid)
      } else {
        setMessage('沒有存進這台裝置')
      }
      return false
    } catch {
      if (active()) setMessage('沒有存進這台裝置')
      return false
    } finally {
      if (active()) setBusy(false)
    }
  }

  function add() {
    const tag = input.trim()
    if (!tag) return
    if (tags.includes(tag)) {
      setInput('')
      return
    }
    void submit([...tags, tag], row, { clear: true })
  }

  function ask(opener, tag) {
    const removing = tag !== undefined
    const title = removing ? '確定要刪除標籤「' + tag + '」嗎？' :
      '確定要將「' + commentTagSubjects.find(([value]) => value === subject)[1] + '」的標籤還原為預設值嗎？'
    const finish = () => {
      if (confirm.current) closeDialog(confirm.current)
      confirm.current = null
    }
    confirm.current = openDialog({
      title, variant: 'compact', parent: parent(), returnFocus: opener, initialFocus: 'button',
      content: <div className="ppt-comments__quick-tags-confirm">
        <NestedActions>
          <NestedButton onClick={finish}>取消</NestedButton>
          <NestedButton primary onClick={() => {
            finish()
            if (removing) setFocusFinish(false)
            void submit(removing ? tags.filter(value => value !== tag) : null, row)
              .then(wrote => { if (wrote && removing && active()) setFocusFinish(true) })
          }}>{removing ? '刪除' : '還原'}</NestedButton>
        </NestedActions>
      </div>,
    })
  }

  return <section className="ppt-comments__tags" aria-labelledby={id + '-heading'}>
    <div className="ppt-comments__tags-head">
      <span id={id + '-heading'}>快速標籤</span>
      <label>科目<select value={subject} disabled={busy} onChange={event => {
        setSubject(event.target.value)
        setInput('')
        setMessage('')
      }}>
        {commentTagSubjects.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <button type="button" ref={editButton} className="ppt-button" disabled={busy || (!editing && !canEdit)}
        onClick={() => {
          setEditing(!editing)
          setInput('')
          setMessage('')
          setDismissed(issue?.id)
        }}>{editing ? '完成' : '編輯'}</button>
    </div>
    <div className="ppt-comments__chips">
      {tags.map(tag => <button type="button" key={tag} className="ppt-button"
        disabled={editing ? !canEdit || busy : disabled}
        aria-label={editing ? '刪除標籤 ' + tag : undefined}
        onClick={event => editing ? ask(event.currentTarget, tag) :
          apply(observation.trim() ? observation + '、' + tag : tag)}>{tag}</button>)}
    </div>
    {editing && <>
      <div className="ppt-comments__tags-input">
        <label htmlFor={id + '-input'}>新標籤</label>
        <input id={id + '-input'} value={input} disabled={busy || !canEdit}
          onChange={event => setInput(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault()
              if (!event.repeat && !busy && canEdit) add()
            }
          }} />
        <button type="button" className="ppt-button" disabled={!canEdit || busy} onClick={add}>新增</button>
      </div>
      <button type="button" className="ppt-button" disabled={!canEdit || busy}
        onClick={event => ask(event.currentTarget)}>還原預設標籤</button>
    </>}
    {row?.pending && <span role="status">待送</span>}
    {showReadError && <div className="ppt-comments__tags-head">
      <span role="alert">目前無法讀取快速標籤</span>
      <button type="button" className="ppt-button" onClick={() => void refresh()}>再試一次</button>
    </div>}
    {error && <span role="alert">{error}</span>}
  </section>
}
