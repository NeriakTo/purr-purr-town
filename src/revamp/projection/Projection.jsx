import { Check, PawPrint } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import ReadErrorBoundary from '../app/ReadErrorBoundary.jsx'
import { machineDate, useDeviceDate } from '../map/today.js'
import { projectors } from '../ops/index.js'
import { useAssignmentRows } from '../read/use-assignment-rows.js'
import { buildProjection } from './projection-model.js'
import './projection.css'

function TaskColumn({ title, items, empty, showDate, checked, toggle }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="ppt-projection__column">
      <h3 id={heading}>{title}</h3>
      {items.length === 0 ? <p>{empty}</p> : (
        <ul>
          {items.map(item => (
            <li key={item.id}>
              <button type="button" aria-pressed={checked.has(item.id)} onClick={() => toggle(item.id)}>
                <span className="ppt-projection__check" aria-hidden="true">
                  {checked.has(item.id) && <Check size={20} />}
                </span>
                {showDate && <time dateTime={item.due}>{item.dueLabel}</time>}
                <span className="ppt-projection__label">
                  {item.title}{item.partialAssigneeCount !== null && ` 只派給部分同學（${item.partialAssigneeCount} 位）`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function ProjectionTasks({ today }) {
  const projected = useAssignmentRows(projectors)
  const model = useMemo(() => projected && buildProjection(projected.rows, today), [projected, today])
  const [checked, setChecked] = useState(() => new Set())

  if (!model) return <p role="status" className="ppt-projection__notice">載入中</p>
  const { tomorrow, later } = model
  const visible = new Set([...tomorrow, ...later].map(item => item.id))
  if ([...checked].some(id => !visible.has(id))) {
    setChecked(new Set([...checked].filter(id => visible.has(id))))
  }

  function toggle(id) {
    setChecked(previous => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  if (visible.size === 0) return (
    <p className="ppt-projection__notice">
      <PawPrint aria-hidden="true" size={44} />
      今日無作業，放學囉！
    </p>
  )

  return (
    <div className="ppt-projection__columns">
      <TaskColumn title="明日作業" empty="明天沒有作業" items={tomorrow} checked={checked} toggle={toggle} />
      <TaskColumn title="排定任務" empty="目前沒有排定任務" items={later} checked={checked} toggle={toggle} showDate />
    </div>
  )
}

export default function Projection() {
  const date = useDeviceDate()
  const today = machineDate(date)
  return (
    <div className="ppt-projection">
      <time className="ppt-projection__date" dateTime={today}>{date}</time>
      <ReadErrorBoundary>
        <ProjectionTasks today={today} />
      </ReadErrorBoundary>
    </div>
  )
}
