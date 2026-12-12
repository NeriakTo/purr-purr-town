import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Avatar from '../avatar/Avatar.jsx'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { spreadsheetErrorMessage } from '../export/load-excel.js'
import { confirmedSchoolCommentClass, settingsSnapshot } from '../settings/settings-data.js'
import { saveAssessmentType } from '../ops/comment-assessment.definitions.js'
import { assessmentPanels } from './assessment-editor-fields.js'
import CommentAssessment from './CommentAssessment.jsx'
import CommentStudentTabs from './CommentStudentTabs.jsx'
import { useAssessmentEditor } from './use-assessment-editor.js'
import { useCommentDestination } from './comment-destination.js'
import { openAssessmentConflict } from './assessment-stale.js'
import { buildComments, commentFields, hasCommentText } from './comment-model.js'
import { statusIcons, termLabel, rowStatus, rowKey, sameKey, matchesSearch } from './comment-row.js'
import { activeCommentClass, readCommentData, subscribeDataChanged, watchCommentClass } from './comment-data.js'
import { exportComments, exportSchoolComments } from './comment-export.js'
import { openCommentImport } from './open-comment-import.js'
import { importReadiness } from './comment-import-plan.js'
import { openCommentConflict } from './open-comment-conflict.js'
import CommentFields from './CommentFields.jsx'
import CommentStopped from './CommentStopped.jsx'
import CommentSuggestion from './CommentSuggestion.jsx'
import { generationEligible, sameCommentTarget, suggestionFor } from './comment-generation.js'
import { showCommentGeneration } from './generation-visibility.js'
import { appendCommentHistory, commentBody, commentHistoryKey, createCommentHistory, stepCommentHistory } from './comment-history.js'
import { useCommentGeneration } from './use-comment-generation.js'
import { useCommentWrites } from './use-comment-writes.js'
import './comments.css'

function showStopped({ finished, remaining, person, sent }, parent, returnFocus) {
  const id = openDialog({
    title: '已停止生成', variant: 'compact', parent, returnFocus,
    content: <CommentStopped finished={finished} remaining={remaining} person={person} sent={sent}
      close={() => dialogStack.closeTree(id)} />,
  })
}

export default function Comments({ db, scope, parent, registerSave, destination }) {
  const [data, setData] = useState()
  const [selected, setSelected] = useState(destination?.semester)
  const [showExportOptions, setShowExportOptions] = useState(false)
  const [expanded, setExpanded] = useState(destination?.studentId ?? null)
  const [query, setQuery] = useState('')
  const [searchText, setSearchText] = useState('')
  const [drafts, setDrafts] = useState({})
  const [errors, setErrors] = useState({})
  const [notice, setNotice] = useState('')
  const [late, setLate] = useState({})
  const [quickTagsReadError, setQuickTagsReadError] = useState(false)
  const [history] = useState(createCommentHistory)
  const { syncInputs } = useAppState()
  const offline = syncInputs.offline || getSyncRuntime()?.isConnectionReady() !== true
  const readNumber = useRef(0)
  const searchNumber = useRef(0)
  const appliedQuery = useRef('')
  const currentTarget = useRef(null)
  const draftRef = useRef({})
  const focused = useRef({})
  const host = useRef(null)
  const batchButton = useRef(null)
  const importFile = useRef(null)
  const importButton = useRef(null)
  const active = useCallback(() => activeCommentClass(db, scope) &&
    dialogStack.getStack().some(entry => entry.id === parent()), [db, scope, parent])
  const demoQuickTags = typeof __PPT_TEST_HOOKS__ !== 'undefined' && __PPT_TEST_HOOKS__ &&
    new URLSearchParams(window.location.search).get('demo') === '1'
  const refreshQuickTags = useCallback(async () => {
    const confirmed = await getSyncRuntime()?.refreshQuickTags(scope)
    if (active()) setQuickTagsReadError(!confirmed)
    return confirmed
  }, [active, scope])
  const refresh = useCallback(async () => {
    const version = ++readNumber.current
    try {
      const current = await readCommentData(db, scope)
      if (active() && version === readNumber.current) {
        if (current) history.reconcile(current)
        setData(current && { ...current, commentHistory: history.snapshot() })
      }
      return current
    } catch {
      if (active() && version === readNumber.current) setData(null)
      return null
    }
  }, [active, db, history, scope])

  useEffect(() => watchCommentClass(db, scope, parent), [db, scope, parent])
  useEffect(() => {
    if (demoQuickTags) return undefined
    return getSyncRuntime()?.watchQuickTags(scope, confirmed => {
      if (active()) setQuickTagsReadError(!confirmed)
    })
  }, [active, demoQuickTags, scope])
  useEffect(() => {
    const stop = subscribeDataChanged(() => { void refresh() })
    void Promise.resolve().then(refresh)
    return stop
  }, [refresh])

  const model = data && buildComments({ ...data, semester: selected })
  const person = model?.students.find(student => student.id === expanded)
  const semester = model?.semester
  const { originals, initialPanel, focus, semesterMissing, clearInitial } = useCommentDestination(destination, model, person)
  const targetKey = person ? commentHistoryKey(rowKey(person, semester)) : null
  useLayoutEffect(() => { currentTarget.current = targetKey }, [targetKey])
  const assessmentEditor = useAssessmentEditor({
    db, scope, person, semester, notCreated: (data?.writeReason || data?.state.notCreated), active, refresh,
  })
  const saveAssessments = assessmentEditor.saveAll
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
    if (!person?.expect || (data.writeReason || data.state.notCreated) ||
        (field === 'comment' && person.projected.comment_locked)) return
    const original = draftRef.current[field] ?? focused.current[field] ??
      { person, semester, expect: person.expect, base: person.projected[field] ?? '' }
    setEditable(field, value === original.base ? null : { ...original, value })
    setError(field, '')
  }

  const { save, moveHistory, saveAll, adopt, lock, issueAction } = useCommentWrites({
    db, scope, active, refresh, history, person, semester, draftRef, focusedRef: focused, currentTargetRef: currentTarget,
    setError, setEditable, setDrafts, setNotice, saveAssessments,
  })

  useLayoutEffect(() => { registerSave(saveAll) })

  function offerLate(student, term, { result, current, snapshot }, startedAt) {
    if (!active() || !current?.confirmedRow || startedAt.rev == null) return
    const key = rowKey(student, term)
    const draft = draftRef.current
    const affected = ['comment', 'motto'].filter(field => draft[field]?.person.id === student.id &&
      draft[field].semester === term && hasCommentText(result.payload[field]))
    if (!affected.length || snapshot.stream.some(op => op.class_seq > result.class_seq &&
      ['comment.save', 'comment.set_lock', 'comment.request_generation', 'comment.apply_generated'].includes(op.type) &&
      sameCommentTarget(op.payload, key))) return
    if (current.confirmedRow.rev === startedAt.rev + 2) {
      for (const field of affected) {
        if ([startedAt.rev, startedAt.rev + 1].includes(draft[field].expect.rev)) {
          setEditable(field, { ...draft[field], expect: { rev: current.confirmedRow.rev } })
        }
      }
    }
    setLate(previous => ({ ...previous, [JSON.stringify(key)]: result.payload }))
  }

  const generation = useCommentGeneration({ db, scope, model, data, active, refresh,
    saveObservation: () => save('observation'), onLate: offerLate, onRequest: history.watchGeneration,
    openStopped: details => showStopped(details, parent(), batchButton.current), offline })

  async function switchView(run, ready = active) {
    if (!await saveAll() || !active() || !ready()) return false
    currentTarget.current = null
    focused.current = {}
    assessmentEditor.reset()
    clearInitial()
    setErrors({})
    setNotice('')
    run()
    return true
  }

  async function searchRoster(value) {
    const request = ++searchNumber.current
    setSearchText(value)
    const apply = () => {
      appliedQuery.current = value
      setQuery(value)
    }
    if (!person || matchesSearch(person, value)) {
      apply()
      return
    }
    const current = () => request === searchNumber.current
    const saved = await switchView(() => { setExpanded(null); apply() }, current)
    if (!saved && active() && current()) setSearchText(appliedQuery.current)
  }

  async function download(school) {
    if (!model) return
    try {
      const options = { students: model.students, downloadHost: host.current }
      if (school) {
        const schoolClass = confirmedSchoolCommentClass(settingsSnapshot(data.confirmed))
        setNotice(schoolClass ? '' : '請先到村莊設定填寫年級和班序')
        if (!schoolClass) return
        await exportSchoolComments({ ...options, schoolClass })
      } else {
        await exportComments({ ...options, classroomName: data.classroomName, semester })
      }
    } catch (error) {
      if (active()) setNotice(spreadsheetErrorMessage(error, '匯出失敗，請再試'))
    }
  }

  async function importSelected(event) {
    const file = event.currentTarget.files[0]
    event.currentTarget.value = ''
    if (!file || !await saveAll() || !active() || dialogStack.getStack().at(-1)?.id !== parent()) return
    openCommentImport({ file, db, scope, parent, active, returnFocus: importButton.current, refresh })
  }

  if (!model) return data === null ? <div className="ppt-comments__message">
    <p role="alert">讀取評語失敗</p><button className="ppt-button" type="button" onClick={() => void refresh()}>再試一次</button>
  </div> : null

  const issues = data.attention.filter(({ operation }) => operation.payload.semester === semester)
  const { progress } = generation
  const showGeneration = showCommentGeneration()
  const generationUnavailable = generation.disabled || offline || (data.writeReason || data.state.notCreated)
  const batchAvailable = model.students.some(student => generationEligible(student, true))
  const importBlocked = importReadiness(data)
  const pendingExportCount = data.queued.filter(op => op.type === 'comment.save' || op.type === saveAssessmentType).length
  const visibleStudents = model.students.filter(student => matchesSearch(student, query))
  const commentHistory = data.commentHistory.get(targetKey)
  const timeline = person && appendCommentHistory(commentHistory?.timeline,
    commentBody(person.projected), drafts.comment?.value ?? commentBody(person.projected))
  return <div className="ppt-comments" ref={host}>
    <div className="ppt-comments__toolbar">
      <label>學期<select value={semester} onChange={event => {
        const value = event.target.value
        event.target.value = semester
        void switchView(() => { setSelected(value); setExpanded(null) })
      }}>
        {model.semesters.map(term => <option key={term} value={term}>{termLabel(term)}</option>)}
      </select></label>
      <div className="ppt-comments__exports">
        <button type="button" className="ppt-button ppt-button--primary" onClick={() => void download(true)}>匯出</button>
        <input ref={importFile} type="file" hidden accept=".xlsx" onChange={event => void importSelected(event)} />
        <button type="button" className="ppt-button" ref={importButton} disabled={Boolean(importBlocked)}
          onClick={() => importFile.current.click()}>匯入學校檔</button>
        <button type="button" className="ppt-button" aria-expanded={showExportOptions}
          onClick={() => setShowExportOptions(open => !open)}>更多匯出選項</button>
        {showExportOptions && <button type="button" className="ppt-button ppt-comments__export-option"
          onClick={() => void download(false)}>匯出五欄評語</button>}
        {pendingExportCount > 0 && <p role="status" className="ppt-comments__export-status">
          還有 {pendingExportCount} 筆評語修改還沒送到伺服器，現在匯出的檔不會包含這些修改
        </p>}
      </div>
      {importBlocked && !(data.writeReason || data.state.notCreated) &&
        (model.students.length > 0 || importBlocked !== '尚無學生資料') && <p role="status">{importBlocked}</p>}
    </div>
    <div className="ppt-comments__stats">
      <span>已完成 {model.completed}/{model.students.length}</span><span>已填紀錄 {model.noted}</span><span>已鎖定 {model.locked}</span>
      {showGeneration && (progress
        ? <button type="button" className="ppt-button" onClick={generation.stop}>停止生成</button>
        : <button type="button" className="ppt-button ppt-button--primary" ref={batchButton}
          disabled={generationUnavailable || generation.busy || !batchAvailable}
          onClick={() => void generation.launch()}>全班一鍵生成</button>)}
    </div>
    {showGeneration && progress && <div className="ppt-comments__stats" role="status" aria-label="生成進度">
      <span>已完成 {progress.finished}</span><span>生成中 {progress.current ? 1 : 0}</span><span>還沒輪到 {progress.remaining.length}</span>
    </div>}
    {(data.writeReason || data.state.notCreated) && <p role="status">{data.writeReason || '這個班沒有建成，不能再記'}</p>}
    {showGeneration && generation.message && <p role="status">{generation.message}</p>}
    {showGeneration && offline && !generation.disabled && batchAvailable && <p role="status">連線後才能產生評語</p>}
    {notice && <p role="alert">{notice}</p>}
    {semesterMissing && <p role="alert">暫時找不到這個學期的評語。</p>}
    {issues.map(entry => {
      const student = model.students.find(item => sameKey(entry.operation.payload, item, semester))
      return <button key={entry.operation.op_id} className="ppt-button ppt-comments__issue" type="button" onClick={event =>
        openCommentConflict({ entry, person: student, parent: parent(), returnFocus: event.currentTarget,
          retry: () => issueAction(entry, true, student?.expect), discard: () => issueAction(entry, false) })}>要處理 {issues.length}</button>
    })}
    <label className="ppt-comments__search">搜尋姓名或座號
      <input type="search" value={searchText} onChange={event => void searchRoster(event.target.value)} />
    </label>
    <div className="ppt-comments__scroll" data-comments-scroll>
      {model.students.length === 0 && <p>尚無學生資料</p>}
      {model.students.length > 0 && visibleStudents.length === 0 && <p role="status">找不到符合的學生</p>}
      {visibleStudents.map(student => {
        const open = student === person
        const suggestion = suggestionFor(data, student, semester, late[JSON.stringify(rowKey(student, semester))])
        const status = rowStatus(student, issues.filter(({ operation }) => sameKey(operation.payload, student, semester)),
          suggestion, progress?.remaining.some(item => item.id === student.id))
        const pendingFields = new Set(data.queued.filter(op => op.type === 'comment.save' && sameKey(op.payload, student, semester))
          .flatMap(op => commentFields.filter(field => Object.hasOwn(op.payload, field))))
        return <section key={student.id} className="ppt-comments__student" ref={open ? focus : undefined}>
          <button type="button" className="ppt-comments__person" aria-expanded={open}
            onClick={() => void switchView(() => setExpanded(open ? null : student.id),
              () => matchesSearch(student, appliedQuery.current))}>
            <Avatar value={student.avatar} />
            <span className="ppt-comments__name">{student.seat != null && <span>{student.seat} </span>}{student.name}</span>
            <span className="ppt-comments__preview">{student.projected.observation}</span>
            {status && <span className="ppt-comments__status"><span aria-hidden="true">{statusIcons[status] ?? '!'}</span> {status}</span>}
            <span aria-hidden="true">{open ? '▴' : '▾'}</span>
          </button>
          {open && <CommentStudentTabs key={student.id + semester} studentName={student.name} beforeChange={saveAll} initialPanel={initialPanel}
            comment={<CommentFields person={{ ...student, pendingFields }} drafts={drafts} originals={originals}
              quickTags={{ db, scope, parent, active, data: data.quickTags, demo: demoQuickTags,
                readError: quickTagsReadError || (offline && !data.quickTags?.known), refresh: refreshQuickTags }}
              disabled={!student.expect || (data.writeReason || data.state.notCreated)} errors={errors} change={change} capture={capture} save={save} lock={lock}
              canUndo={!commentHistory?.awaitingAdoption && Boolean(stepCommentHistory(timeline, -1))}
              canRedo={!commentHistory?.awaitingAdoption && Boolean(stepCommentHistory(timeline, 1))}
              moveHistory={moveHistory}>
              {showGeneration && <button type="button" className="ppt-button ppt-comments__generate"
                disabled={generationUnavailable || generation.busy || !generationEligible(student, false, drafts.observation?.value)}
                onClick={() => void generation.launch(student, draftRef.current.observation?.value ?? student.projected.observation)}>幫我寫</button>}
              <CommentSuggestion person={student} suggestion={suggestion} disabled={!student.expect || (data.writeReason || data.state.notCreated)} adopt={adopt} />
            </CommentFields>}
            renderAssessment={kind => <CommentAssessment kind={kind} assessment={student.assessment} editor={assessmentEditor} originals={originals}
              notCreated={(data.writeReason || data.state.notCreated)}
              attention={data.assessmentAttention.filter(({ operation }) => sameKey(operation.payload, student, semester) &&
                assessmentPanels[kind].fields.some(({ key }) => Object.hasOwn(operation.payload, key)))}
              openIssue={(entry, returnFocus) => openAssessmentConflict({
                entry, person: student, parent: parent(), returnFocus,
                editor: assessmentEditor, issueAction, readOnly: (data.writeReason || data.state.notCreated),
              })} />}
          />}
        </section>
      })}
    </div>
  </div>
}
