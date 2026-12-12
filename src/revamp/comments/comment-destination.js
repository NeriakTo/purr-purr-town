import { useCallback, useRef, useState } from 'react'
import { assessmentPanels } from './assessment-editor-fields.js'

export function destinationChanges(changes = []) {
  return changes.filter(({ before, after }) => before !== after).map(({ field, before }) => ({ field, before }))
}

export function destinationPanel(destination) {
  if (destination.kind !== 'assessment') return 'comment'
  const hasChange = panel => assessmentPanels[panel].fields.some(({ key }) =>
    destination.changes.some(({ field }) => field === key))
  return !hasChange('behavior') && hasChange('records') ? 'records' : 'behavior'
}

export function originalValue(value) {
  if (typeof value === 'boolean') return value ? '已鎖定' : '未鎖定'
  return value || '（空白）'
}

export function useCommentDestination(destination, model, person) {
  const [initial, setInitial] = useState(true)
  const focused = useRef(false)
  const semesterMissing = destination && model && !model.semesters.includes(destination.semester)
  const originals = destination && model?.semester === destination.semester && person?.id === destination.studentId
    ? new Map(destination.changes.map(({ field, before }) => [field, before])) : undefined
  const focus = useCallback(node => {
    if (!node || focused.current) return
    const frame = requestAnimationFrame(() => {
      if (focused.current) return
      const control = node.querySelector('[data-history-destination]')
      const scroll = node.closest('[data-comments-scroll]')
      if (!control || !scroll) return
      const target = control.disabled
        ? control.closest('.ppt-comments__field, .ppt-comments__rating, .ppt-comments__assessment-text')
        : control
      if (control.disabled) target.tabIndex = -1
      const bounds = target.getBoundingClientRect()
      scroll.scrollTop += bounds.top - scroll.getBoundingClientRect().top + (bounds.height - scroll.clientHeight) / 2
      target.focus({ preventScroll: true })
      focused.current = true
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  return {
    originals,
    initialPanel: initial && destination?.studentId === person?.id && destination ? destinationPanel(destination) : undefined,
    focus: initial && originals?.size ? focus : undefined,
    semesterMissing,
    clearInitial: () => setInitial(false),
  }
}
