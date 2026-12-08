import { AppearanceIcon } from '../ui/AppearanceIcon.jsx'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useSensor, useSensors } from '@dnd-kit/core'
import { spreadsheetErrorMessage } from '../export/load-excel.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { SeatingGrid } from './SeatingGrid.jsx'
import { SeatingPanel } from './SeatingPanel.jsx'
import { SeatingToolbar } from './SeatingToolbar.jsx'
import {
  clearSeats, objectCatalog, objectLabel, overlappingObjectNames, overlappingObjectNotice, placeItem,
  releasedSeatNotice, removeCustomObject, removeOverlappingObjects, resizeSeating, studentLabel,
} from './seating-model.js'
import { originalSeatingMarks, originalSeatingSummary, restoreOriginalSeating } from './seating-original.js'
import { comparable } from './seating-write.js'

const RestoreIcon = () => <AppearanceIcon><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4M12 8.2V12l2.6 1.7"/></AppearanceIcon>

const noAnnouncement = () => undefined
const accessibility = {
  screenReaderInstructions: { draggable: '' },
  announcements: {
    onDragStart: noAnnouncement, onDragOver: noAnnouncement, onDragEnd: noAnnouncement, onDragCancel: noAnnouncement,
  },
}

export function SeatingEditor({ first, students, reservedStudents, notCreated, writeReason, registerClose, onSave, onReload, onExport, onPrint, isActive,
  readFailed, originalChanges }) {
  const [base, setBase] = useState(first)
  const [value, setValue] = useState(first.value)
  const [reset, setReset] = useState(0)
  const [problem, setProblem] = useState('')
  const [selected, setSelected] = useState(null)
  const [drag, setDrag] = useState(null)
  const [busy, setBusy] = useState(false)
  const [blockedRestore, setBlockedRestore] = useState(null)
  const [releasedSeat, setReleasedSeat] = useState('')
  const [removedOnSave, setRemovedOnSave] = useState('')
  const saving = useRef(false)
  const cancelDrag = useRef(false)
  const body = useRef(null)
  const objects = useMemo(() => objectCatalog(value), [value])
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const disabled = busy || notCreated || Boolean(writeReason)
  const originalSummary = blockedRestore === null && originalChanges && originalSeatingSummary(originalChanges, students)
  const blockedIds = blockedRestore?.students
  const marks = originalSummary || blockedIds?.length ? originalSeatingMarks(value, originalChanges, students, blockedIds) : null
  const blockedStudents = blockedIds?.map(id => students.get(id)).filter(Boolean) ?? []
  const blockedObjectNames = blockedRestore?.objectNames ?? []
  const saveDraft = useMemo(() => removeOverlappingObjects(value), [value])
  const saveObjectNames = overlappingObjectNames(saveDraft.blockedObjects, objects)
  const saveNotice = !notCreated && !writeReason && (saveObjectNames.length
    ? '存檔時會移除與學生同格的物件：' + saveObjectNames.join('、') : removedOnSave)

  function applyOriginal() {
    const { value: restored, blocked, blockedObjects } = restoreOriginalSeating(value, originalChanges, students)
    const restoredCatalog = objectCatalog(restored)
    setValue(restored)
    setBlockedRestore({
      students: blocked,
      objectNames: overlappingObjectNames(blockedObjects, restoredCatalog),
    })
    setSelected(null)
    setReleasedSeat('')
    setProblem('')
    setReset(version => version + 1)
    body.current?.closest('[data-ppt-dialog]')?.querySelector('.ppt-dialog__close')?.focus()
  }

  function place(item, key) {
    if (disabled) return false
    const next = placeItem(value, item, key, students)
    if (next === value) return false
    const former = item.object && Object.hasOwn(value.seats, key) && !Object.hasOwn(next.seats, key)
    const student = former && reservedStudents.get(value.seats[key])
    setReleasedSeat(former ? releasedSeatNotice(student) : '')
    setValue(next)
    setProblem('')
    return true
  }

  function chooseCell(key, item) {
    if (disabled) return
    if (!selected) setSelected(item ?? null)
    else if (selected.from === key) setSelected(null)
    else if (selected.object && selected.from) setSelected(item ?? null)
    else if (place(selected, key)) setSelected(null)
  }

  function chooseSource(item) {
    if (disabled) return
    const again = (item.student && item.student === selected?.student && !selected.from)
      || (item.object && item.object === selected?.object && !selected.from)
    setSelected(again ? null : item)
  }

  function conflict(returnFocus) {
    openNestedDialog({
      title: '座位表剛被另一台裝置改過',
      returnFocus,
      content: ({ close }) => <>
        <p><strong>你這次排的還沒存</strong></p>
        <p>重新載入會換成另一台存的版本，你這次排的不會留</p>
        <NestedActions>
          <NestedButton onClick={close}>取消</NestedButton>
          <NestedButton primary onClick={async () => {
            const latest = await onReload().catch(() => null)
            if (!isActive()) return
            if (latest?.value) {
              setBase(latest)
              setValue(latest.value)
              setBlockedRestore(null)
              setReleasedSeat('')
              setRemovedOnSave('')
              setSelected(null)
              setProblem('')
              setReset(version => version + 1)
            } else setProblem('座位表讀取失敗，請再開一次')
            close()
          }}>重新載入</NestedButton>
        </NestedActions>
      </>,
    })
  }

  useLayoutEffect(() => registerClose(async (close, viaEscape) => {
    if (viaEscape && (selected || drag)) {
      cancelDrag.current = Boolean(drag)
      setSelected(null)
      setDrag(null)
      return
    }
    if (saving.current) return
    if (notCreated || writeReason || comparable(saveDraft.value) === comparable(base.value)) {
      close()
      return
    }
    saving.current = true
    setBusy(true)
    if (saveObjectNames.length) {
      setValue(saveDraft.value)
      setRemovedOnSave(overlappingObjectNotice(saveObjectNames))
    }
    const result = await onSave(base, saveDraft.value).catch(() => null)
    if (!isActive()) return
    if (result?.kind === 'created' || result?.code === 'CLASS_NOT_CREATED') close()
    else if (result?.code === 'SEATING_STALE') {
      const closeControl = body.current?.closest('[data-ppt-dialog]')?.querySelector('.ppt-dialog__close')
      conflict(closeControl)
    } else setProblem('座位表還沒存，請再試一次')
    saving.current = false
    setBusy(false)
  }))

  function focusGrid() {
    body.current?.querySelector('[data-seating-position][tabindex="0"]')?.focus()
  }

  return <>
    <div className="ppt-seating__toolbar" key={reset}>
      <SeatingToolbar value={value} disabled={disabled} onProblem={setProblem}
        onSize={(dimension, size) => {
          setValue(current => resizeSeating(current, dimension, size, students))
          setSelected(null)
        }}
        onView={() => setValue(current => ({ ...current, view: current.view === 'student' ? 'teacher' : 'student' }))}
        onClear={() => {
          setValue(current => clearSeats(current, students))
          setSelected(null)
          setProblem('')
        }}
        onExport={async () => {
          setProblem('')
          try { await onExport(value, students, objects) }
          catch (error) { if (isActive()) setProblem(spreadsheetErrorMessage(error, '匯出失敗，請再試一次')) }
        }}
        onPrint={() => {
          setProblem('')
          try { onPrint(value, students, objects) }
          catch { setProblem('無法開啟列印視窗') }
        }} />
    </div>
    {(originalSummary || blockedStudents.length > 0 || blockedObjectNames.length > 0 || releasedSeat || saveNotice) && <div className="ppt-seating__original">
      {originalSummary && <>
        <span className="ppt-seating__restore-icon"><RestoreIcon /></span>
        <p><b>小野修改前：</b>{originalSummary.slice('小野修改前：'.length)}</p>
        <button type="button" className="ppt-look-btn ppt-look-btn--primary" disabled={disabled} onClick={applyOriginal}>
          <RestoreIcon />排回小野修改前
        </button>
      </>}
      {blockedStudents.length > 0 &&
        <p role="status">{blockedStudents.length} 位村民沒排回，原位置已有人或物件：{blockedStudents.map(studentLabel).join('、')}</p>}
      {blockedObjectNames.length > 0 &&
        <p role="status">{overlappingObjectNotice(blockedObjectNames)}</p>}
      {releasedSeat && <p role="status">{releasedSeat}</p>}
      {saveNotice && <p role="status">{saveNotice}</p>}
    </div>}
    <div className="ppt-seating__body" ref={body}>
      <DndContext sensors={sensors} collisionDetection={pointerWithin} accessibility={accessibility}
        onDragStart={({ active }) => {
          cancelDrag.current = false
          setSelected(null)
          setDrag(active.data.current.item)
        }}
        onDragCancel={() => setDrag(null)}
        onDragEnd={({ active, over }) => {
          if (over && !cancelDrag.current) place(active.data.current.item, over.id)
          setDrag(null)
        }}>
        <SeatingPanel value={value} students={students} disabled={disabled} selected={selected}
          onChoose={chooseSource} onProblem={setProblem} focusGrid={focusGrid}
          onAdd={object => setValue(current => ({ ...current, custom_objects: [...current.custom_objects, object] }))}
          onRemove={id => {
            setValue(current => removeCustomObject(current, id))
            if (selected?.object === id) setSelected(null)
          }} />
        <SeatingGrid value={value} students={students} objects={objects} selected={selected} disabled={disabled} marks={marks}
          notCreated={notCreated} writeReason={writeReason} problem={problem || (readFailed ? '座位表讀取失敗，請再開一次' : '')} onChoose={chooseCell} onCancel={() => { setSelected(null); focusGrid() }} onRemove={key => {
            const { [key]: removed, ...remaining } = value.objects
            if (removed !== undefined) setValue({ ...value, objects: remaining })
            setSelected(null)
            focusGrid()
          }} />
        <DragOverlay dropAnimation={null}>
          {drag && <span aria-hidden="true" className="ppt-seating__drag">
            {drag.object ? objectLabel(objects.get(drag.object)) : studentLabel(students.get(drag.student))}
          </span>}
        </DragOverlay>
      </DndContext>
    </div>
  </>
}
