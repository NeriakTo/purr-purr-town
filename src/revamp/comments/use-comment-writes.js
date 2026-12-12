import { useRef } from 'react'
import { notifyDataChanged } from '../app/data-access.js'
import { deleteNeedsAttention } from '../storage/queue-storage.js'
import { saveAssessmentType } from '../ops/comment-assessment.definitions.js'
import { sameAssessmentBasis } from './assessment-editor-fields.js'
import { buildComments, commentFields } from './comment-model.js'
import { rowKey, sameKey } from './comment-row.js'
import { queueComment } from './comment-data.js'
import { suggestionFields, suggestionFor } from './comment-generation.js'
import { alignCommentHistory, commentBody, commentHistoryKey, stepCommentHistory } from './comment-history.js'

const localFailure = '沒有存進這台裝置'
const locks = ({ comment_locked, motto_locked }) => ({ comment_locked: Boolean(comment_locked), motto_locked: Boolean(motto_locked) })

function currentStudent(data, target) {
  const view = data && buildComments({ ...data, semester: target.semester })
  return view?.semester === target.semester ? view.students.find(student => student.id === target.student_id) : null
}

export function useCommentWrites({
  db, scope, active, refresh, history, person, semester, draftRef, focusedRef, currentTargetRef,
  setError, setEditable, setDrafts, setNotice, saveAssessments,
}) {
  const nextWrite = useRef(Promise.resolve())
  const commentSave = useRef(null)

  const queue = (type, input, options) => queueComment(db, scope, type, input, active, options)

  function serialize(run) {
    const write = nextWrite.current.then(run)
    nextWrite.current = write
    return write
  }

  function save(field) {
    const requested = draftRef.current[field]
    if (field === 'comment' && requested && commentSave.current?.draft === requested) return commentSave.current.write
    const write = serialize(async () => {
      delete focusedRef.current[field]
      const draft = draftRef.current[field]
      if (!draft) return true
      if (!active()) return false
      const target = rowKey(draft.person, draft.semester)
      let queued
      let current
      try {
        if (field === 'comment') {
          const latest = await refresh()
          current = currentStudent(latest, target)
          if (!active()) return false
          if (!current?.expect || latest.writeReason || latest.state.notCreated || current.projected.comment_locked) {
            setError(field, localFailure)
            return false
          }
        }
        queued = await queueComment(db, scope, 'comment.save', {
          ...target, [field]: draft.value, expect: draft.expect,
        }, active)
      } catch {
        queued = null
      }
      if (!active()) return false
      if (!queued) {
        setError(field, localFailure)
        return false
      }
      if (field === 'comment') history.record(target, commentBody(current.projected), draft.value, queued)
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
    if (field === 'comment' && requested) {
      const pending = { draft: requested, write }
      commentSave.current = pending
      void write.then(() => { if (commentSave.current === pending) commentSave.current = null })
    }
    return write
  }

  function moveHistory(direction) {
    const target = rowKey(person, semester)
    const alive = () => active() && currentTargetRef.current === commentHistoryKey(target)
    const saving = save('comment')
    return serialize(async () => {
      if (!await saving || !alive()) return
      const latest = await refresh()
      const current = currentStudent(latest, target)
      if (!alive() || !current?.expect || latest.writeReason || latest.state.notCreated || current.projected.comment_locked) return
      const before = commentBody(current.projected)
      const { timeline, awaitingAdoption } = history.read(target)
      const step = stepCommentHistory(alignCommentHistory(timeline, before), direction)
      if (awaitingAdoption || !step || step.values[step.index] === before) return
      const queued = await queueComment(db, scope, 'comment.save', {
        ...target, comment: step.values[step.index], expect: current.expect,
      }, alive).catch(() => null)
      if (!alive()) return
      if (!queued) {
        setError('comment', localFailure)
        return
      }
      history.write(target, step, queued)
      setError('comment', '')
      await refresh()
    })
  }

  async function saveAll(skipComment = false) {
    for (const field of commentFields) {
      if (skipComment && field === 'comment') continue
      if (!await save(field)) return false
    }
    return active() && await saveAssessments()
  }

  async function adopt(suggested) {
    if (!person || !await saveAll() || !active()) return
    const target = rowKey(person, semester)
    const alive = () => active() && currentTargetRef.current === commentHistoryKey(target)
    return serialize(async () => {
      const latest = await refresh()
      const current = currentStudent(latest, target)
      if (!alive() || !current?.expect || latest.writeReason || latest.state.notCreated) return
      const suggestion = suggestionFor(latest, current, semester, suggested)
      if (!suggestion || suggestion.pending) return
      const fields = suggestionFields(current.projected, suggestion.candidate)
      if (!Object.keys(fields).length) return
      const queued = await queueComment(db, scope, 'comment.save', { ...target, ...fields, expect: current.expect },
        alive, { suggestion: suggested.request_op_id }).catch(() => null)
      if (!alive()) return
      if (queued === null) setNotice(localFailure)
      else {
        if (queued && Object.hasOwn(fields, 'comment')) history.record(target, commentBody(current.projected), fields.comment, queued, true)
        setNotice('')
        await refresh()
      }
    })
  }

  async function lock(field, value) {
    if (!person) return
    const unlockDraft = field === 'comment' && !value && person.projected.comment_locked && draftRef.current.comment
    if (!await saveAll(Boolean(unlockDraft)) || !active()) return
    const latest = await refresh()
    const current = latest && buildComments({ ...latest, semester }).students.find(student => student.id === person.id)
    if (!current?.expect || (latest.writeReason || latest.state.notCreated)) return
    const queued = await queue('comment.set_lock', {
      ...rowKey(person, semester), ...locks(current.projected), [field + '_locked']: value, expect: current.expect,
    }).catch(() => null)
    if (active() && !queued) setError(field, localFailure)
    if (queued) {
      if (unlockDraft && unlockDraft === draftRef.current.comment && current.projected.comment_locked &&
          unlockDraft.base === commentBody(current.projected)) {
        setEditable('comment', { ...unlockDraft, expect: { after_op: queued.op_id } })
        setError('comment', '')
      }
      await refresh()
    }
  }

  async function issueAction(entry, retry, reviewed) {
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
    const view = latest && buildComments({ ...latest, semester })
    const current = view?.semester === semester && view.students.find(student =>
      sameKey(entry.operation.payload, student, semester))
    const { operation } = entry
    const assessment = operation.type === saveAssessmentType
    const basis = assessment ? current?.assessment.expect : current?.expect
    if (!active() || !sameAssessmentBasis(basis, reviewed) || (latest.writeReason || latest.state.notCreated)) return false
    if (assessment) {
      return Boolean(await queue(operation.type, { ...operation.payload, expect: basis },
        { replacement: operation.op_id }).catch(() => null))
    }
    if (commentFields.some(field => Object.hasOwn(operation.payload, field) && current.projected[field + '_locked'])) return false
    const suggestion = latest.drafts.find(({ draft }) =>
      draft?.kind === 'comment-suggestion' && draft.operationId === operation.op_id)?.draft.requestId
    const queued = await queue(operation.type, { ...operation.payload, expect: current.expect },
      { replacement: operation.op_id, suggestion }).catch(() => null)
    if (queued && suggestion && Object.hasOwn(operation.payload, 'comment')) {
      history.record(operation.payload, commentBody(current.projected), operation.payload.comment, queued, true)
      await refresh()
    }
    return Boolean(queued)
  }

  return { save, moveHistory, saveAll, adopt, lock, issueAction }
}
