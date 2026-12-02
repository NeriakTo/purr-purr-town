import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { canAssign, villagerLabel } from './payroll-preview.js'

export function JobAssignees({ jobs, firstJob, students, close, onSave, quick }) {
  const reason = useClassWritePolicy()?.reason
  const [selected, setSelected] = useState(firstJob)
  const [assignments, setAssignments] = useState(new Map())
  const job = jobs.find(job => job.id === selected)
  const assigned = assignments.get(job.id) ?? job.assignee_ids
  const eligible = [...students.values()].filter(canAssign)
  const remaining = eligible.filter(student => !assigned.includes(student.id))
  function setAssigned(ids) {
    if (reason) return
    setAssignments(previous => new Map(previous).set(job.id, ids))
  }

  return <div className="ppt-settings-child ppt-settings-assign">
    <div className={quick ? 'ppt-settings__scroll ppt-settings__quick' : 'ppt-settings__scroll'}>
      {quick && <label>職稱
        <select size={Math.min(jobs.length, 6)} value={selected} onChange={event => setSelected(event.target.value)}>
          {jobs.map(job => <option value={job.id} key={job.id}>{job.title}</option>)}
        </select>
      </label>}
      <div>
        <div className="ppt-settings__actions">
          <button type="button" className="ppt-button" disabled={Boolean(reason)} onClick={() => setAssigned([...assigned, ...remaining.map(student => student.id)])}>全選</button>
          <button type="button" className="ppt-button" disabled={Boolean(reason)} onClick={() => setAssigned([])}>清空</button>
        </div>
        <div className="ppt-settings__assignees">
          <section className="ppt-settings__section">
            <h3>已指派</h3>
            <p>已指派 {assigned.length} 人</p>
            {assigned.map(id => {
              const student = students.get(id)
              const label = student ? villagerLabel(student) : id
              return <button key={id} type="button" className="ppt-button" disabled={Boolean(reason)} aria-label={`移除指派：${student?.name ?? id}`}
                onClick={() => setAssigned(assigned.filter(other => other !== id))}>{label}</button>
            })}
          </section>
          <section className="ppt-settings__section">
            <h3>未指派</h3>
            {remaining.map(student => <button key={student.id} type="button" className="ppt-button" disabled={Boolean(reason)}
              onClick={() => setAssigned([...assigned, student.id])}>{villagerLabel(student)}</button>)}
          </section>
        </div>
      </div>
    </div>
    {reason && <p role="status">{reason}</p>}
    <NestedActions>
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={Boolean(reason)} onClick={() => { onSave(assignments); close() }}>確定</NestedButton>
    </NestedActions>
  </div>
}
