import { useState } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { SeatingAvatar } from './SeatingAvatar.jsx'
import { cellContent, displayPositions, objectLabel } from './seating-model.js'

const shift = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }

function SeatingCell({ position, content, disabled, tabIndex, selected, onChoose, onRemove, onKeyDown }) {
  const { student, object, text } = content
  const item = student && { student: student.id, from: position }
  const { setNodeRef: setDragNode, listeners } = useDraggable({ id: 'seated:' + position, data: { item }, disabled: disabled || !item })
  const { setNodeRef: setDropNode, isOver } = useDroppable({ id: position, disabled })
  const [row, col] = position.split('_').map(Number)
  return <div ref={setDropNode}
    className="ppt-seating__cell"
    data-kind={student ? 'student' : object ? 'object' : 'empty'}
    data-over={isOver || undefined} data-selected={selected?.from === position || undefined}>
    <button type="button" ref={setDragNode} {...listeners}
      data-seating-position={position} data-draggable={Boolean(student) || undefined}
      aria-label={`第 ${row + 1} 行第 ${col + 1} 列、${text}`}
      aria-pressed={student ? selected?.from === position : undefined}
      disabled={disabled} tabIndex={tabIndex}
      onKeyDown={onKeyDown} onClick={() => onChoose(position, item)}>
      {student ? <>
        <SeatingAvatar value={student.avatar} />
        <span className="ppt-seating__student-label"><b>{student.seat}號</b>{' '}<span>{student.name}</span></span>
      </> : <span>{text}</span>}
    </button>
    {object && <button type="button" className="ppt-seating__remove-cell"
      aria-label={'移除座位格物件 ' + objectLabel(object)} disabled={disabled}
      onClick={() => onRemove(position)}>移除</button>}
  </div>
}

export function SeatingGrid({ value, students, objects, selected, disabled, notCreated, writeReason, problem, onChoose, onRemove }) {
  const [focused, setFocused] = useState(null)
  const keys = displayPositions(value)
  const current = keys.includes(focused) ? focused : keys[0]
  const podium = <div className="ppt-seating__podium"><span>講台</span></div>
  function move(event, index) {
    const offset = shift[event.key]
    if (!offset) return
    const row = Math.floor(index / value.cols) + offset[0]
    const col = index % value.cols + offset[1]
    event.preventDefault()
    if (row < 0 || row >= value.rows || col < 0 || col >= value.cols) return
    const key = keys[row * value.cols + col]
    event.currentTarget.closest('.ppt-seating__grid').querySelector(`[data-seating-position="${key}"]`)?.focus()
  }
  return <section className="ppt-seating__room">
    {(notCreated || writeReason) && <p className="ppt-seating__notice">{writeReason || '這個班沒有建成，不能再記'}</p>}
    {problem && <p className="ppt-seating__notice" role="alert">{problem}</p>}
    <div className="ppt-seating__scroll" data-seating-scroll="">
      <div className="ppt-seating__layout" style={{ '--ppt-seating-cols': value.cols }}>
        {value.view !== 'student' && podium}
        <div className="ppt-seating__grid" role="group" aria-label={`座位格 ${value.rows} 行 ${value.cols} 列`}
          onFocus={event => { if (event.target.dataset.seatingPosition) setFocused(event.target.dataset.seatingPosition) }}>
          {keys.map((position, index) => <SeatingCell key={position} position={position} selected={selected}
            content={cellContent(value, position, students, objects)} disabled={disabled}
            tabIndex={position === current ? 0 : -1} onChoose={onChoose} onRemove={onRemove}
            onKeyDown={event => move(event, index)} />)}
        </div>
        {value.view === 'student' && podium}
      </div>
    </div>
  </section>
}
