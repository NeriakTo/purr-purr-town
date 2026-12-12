import { useCallback, useRef, useState } from 'react'
import { saveAssessmentType } from '../ops/comment-assessment.definitions.js'
import { defaultRating, ratingFields, sameAssessmentBasis } from './assessment-editor-fields.js'
import { focusLocalAssessmentIssue } from './assessment-stale.js'
import { localAssessmentStale, queueComment } from './comment-data.js'

// 這些控制項會走 saveAll，離焦時交給同一次切換處理。
const viewTargets = '[role="tab"], .ppt-comments__person, .ppt-comments__toolbar select, .ppt-dialog__close, .ppt-dialog__back'

export function useAssessmentEditor({ db, scope, person, semester, notCreated, active, refresh }) {
  const [drafts, setDrafts] = useState({})
  const [error, setError] = useState(false)
  const draftRef = useRef({})
  const focused = useRef({})
  const nextWrite = useRef(Promise.resolve())
  const writing = useRef(new Map())
  const presetWrite = useRef(null)
  const presetIntent = useRef(null)

  const updateDrafts = useCallback(next => {
    draftRef.current = next
    setDrafts(next)
  }, [])

  const basis = (field, element) => person?.assessment.expect && !notCreated ? {
    key: { student_id: person.id, semester },
    expect: person.assessment.expect,
    base: person.assessment.projected[field],
    element,
  } : null

  function capture(field, element) {
    focused.current[field] = basis(field, element)
  }

  function change(field, element) {
    if (!person?.assessment.expect || notCreated) return
    const original = draftRef.current[field] ?? focused.current[field] ?? basis(field, element)
    updateDrafts({ ...draftRef.current, [field]: { ...original, value: element.value } })
    setError(false)
  }

  const serialize = useCallback(run => {
    const write = nextWrite.current.then(run)
    nextWrite.current = write
    return write
  }, [])

  const commit = useCallback(async ({ key, expect }, fields, { field, retry } = {}) => {
    if (!active()) return false
    const queued = await queueComment(db, scope, saveAssessmentType, {
      ...key, ...fields, expect,
    }, active, { reportAssessmentStale: Boolean(field) }).catch(() => null)
    if (!active()) return false
    if (!queued || queued === localAssessmentStale) {
      if (retry) return false
      if (queued === localAssessmentStale) {
        updateDrafts({ ...draftRef.current, [field]: { ...draftRef.current[field], stale: true } })
        setError(false)
      } else setError(true)
      return false
    }

    // 同一基線上的本機編輯接續自己剛完成的操作，原先捕捉的其他基線維持原樣。
    const sameTargetAndBasis = draft => draft?.key.student_id === key.student_id && draft.key.semester === key.semester &&
      sameAssessmentBasis(draft.expect, expect)
    const nextBasis = { after_op: queued.op_id }
    const advance = ([field, draft]) => [field, sameTargetAndBasis(draft) ? {
      ...draft, expect: nextBasis, base: Object.hasOwn(fields, field) ? fields[field] : draft.base,
    } : draft]
    await refresh()
    if (!active()) return false
    focused.current = Object.fromEntries(Object.entries(focused.current).map(advance))
    updateDrafts(Object.fromEntries(Object.entries(draftRef.current).map(advance)))
    const preset = presetIntent.current
    if (sameTargetAndBasis(preset)) {
      presetIntent.current = { ...preset, expect: nextBasis, projected: { ...preset.projected, ...fields } }
    }
    setError(false)
    return true
  }, [active, db, refresh, scope, updateDrafts])

  const clearDraft = useCallback(field => {
    const next = { ...draftRef.current }
    delete next[field]
    updateDrafts(next)
  }, [updateDrafts])

  const save = useCallback(field => {
    if (writing.current.has(field)) return writing.current.get(field)
    const run = serialize(async () => {
      let draft = draftRef.current[field]
      if (draft?.stale) return false
      while (draft && draft.value !== draft.base) {
        if (!await commit(draft, { [field]: draft.value }, { field })) return false
        draft = draftRef.current[field]
      }
      if (draft) clearDraft(field)
      return true
    }).finally(() => { writing.current.delete(field) })
    writing.current.set(field, run)
    return run
  }, [clearDraft, commit, serialize])

  function resolveStale(field, retry, reviewed) {
    return serialize(async () => {
      const draft = draftRef.current[field]
      if (!active() || !draft?.stale) return false
      if (retry && (!reviewed || !await commit({ ...draft, expect: reviewed }, { [field]: draft.value }, { field, retry }))) return false
      clearDraft(field)
      return true
    })
  }

  function blur(field, target) {
    delete focused.current[field]
    if (!target?.closest?.(viewTargets)) void save(field)
  }

  const saveAll = useCallback(async () => {
    while (active()) {
      if (presetWrite.current && !await presetWrite.current) return false
      const [field] = Object.keys(draftRef.current)
      if (!field) return active()
      if (!await save(field)) {
        const draft = draftRef.current[field]
        if (active() && draft) {
          if (draft.stale) focusLocalAssessmentIssue(draft)
          else draft.element.focus()
        }
        return false
      }
    }
    return false
  }, [active, save])

  function preset() {
    if (presetWrite.current || !person?.assessment.expect || notCreated) return
    const stale = Object.values(draftRef.current).find(draft => draft.stale)
    if (stale) return focusLocalAssessmentIssue(stale)
    const { expect, projected } = person.assessment
    presetIntent.current = { key: { student_id: person.id, semester }, expect, projected, before: draftRef.current }
    presetWrite.current = serialize(async () => {
      if (!active()) return false
      const intent = presetIntent.current
      const fields = Object.fromEntries(ratingFields.filter(field => intent.projected[field] !== defaultRating)
        .map(field => [field, defaultRating]))
      const saved = !Object.keys(fields).length || await commit(intent, fields)
      if (!saved) return false
      const next = { ...draftRef.current }
      for (const field of ratingFields) {
        // 進行中的預設覆蓋已選評等，點擊後才做的編輯保留給下一筆。
        if (intent.before[field] && intent.before[field].value === next[field]?.value) delete next[field]
      }
      updateDrafts(next)
      setError(false)
      return true
    }).finally(() => {
      presetIntent.current = null
      presetWrite.current = null
    })
    return presetWrite.current
  }

  const reset = () => {
    focused.current = {}
    setError(false)
  }

  return { drafts, error, capture, change, blur, save, saveAll, preset, reset, resolveStale }
}
