import { useState } from 'react'
import { closeDialog, openDialog } from '../app/dialog-stack.js'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { JOB_CYCLES } from '../ops/job.definitions.js'
import { JobAssignees } from './JobAssignees.jsx'
import { SettingIconPicker } from './SettingIconPicker.jsx'
import { jobAddress, jobCategories, jobCategoryKeys } from './settings-data.js'
import { SettingsHistoryOriginal } from './settings-history-destination.jsx'
import { useSettingsHistoryDestination } from './settings-history-destination.js'

export function JobSettings({ jobs, students, dutyId, setJob, setAssignments, disabled, onExport, onPayroll, affected, destination }) {
  const [showDisabled, setShowDisabled] = useState(() => jobs.some(job => job.id === destination?.id && job.disabled))
  const destinationProps = useSettingsHistoryDestination(destination)
  const inactiveCount = jobs.filter(job => job.disabled).length
  const assignableJobs = jobs.filter(job => !job.disabled && job.id !== dutyId)
  function assign(job, returnFocus, quick = false) {
    const eligibleJobs = quick ? assignableJobs : [job]
    const id = openDialog({
      title: quick ? '快速分配' : '指派村民', size: 'M', returnFocus,
      content: <JobAssignees jobs={eligibleJobs} firstJob={job.id} students={students} quick={quick}
        close={() => closeDialog(id)} onSave={setAssignments} />,
    })
  }
  function icon(job, returnFocus) {
    openNestedDialog({
      title: '選擇圖示', returnFocus,
      content: ({ close }) => <SettingIconPicker value={job.icon} close={close}
        onSelect={next => setJob(job.id, { icon: next })} />,
    })
  }

  return <>
    <div className="ppt-settings__actions">
      <button type="button" className="ppt-button" disabled={disabled || !assignableJobs.length}
        onClick={event => assign(assignableJobs[0], event.currentTarget, true)}>快速分配</button>
      <button type="button" className="ppt-button" disabled={!jobs.some(job => !job.disabled)} onClick={onExport}>匯出</button>
      <button type="button" className="ppt-button ppt-settings__primary" disabled={disabled}
        onClick={event => onPayroll(event.currentTarget)}>發放薪資</button>
      {inactiveCount > 0 && <label className="ppt-settings__check"><input type="checkbox" checked={showDisabled}
        onChange={event => setShowDisabled(event.target.checked)} />顯示已停用 {inactiveCount}</label>}
    </div>
    {!jobs.length && <p>尚無職務</p>}
    <div className="ppt-settings__jobs">
      {jobs.filter(job => !job.disabled || showDisabled).map(job => {
        const currentCategory = jobCategoryKeys[job.category] ?? job.category ?? 'other'
        const locked = disabled || job.disabled
        const invalid = affected.has(jobAddress(job.id)) || undefined
        const target = job.id === destination?.id
        const field = name => target ? name : undefined
        return <section className="ppt-settings__job" key={job.id} data-affected={invalid} data-job-id={job.id}
          {...(target && destinationProps)}>
          <div className="ppt-settings__icon"><span>圖示</span><button className="ppt-button" type="button"
            data-history-field={field('icon')}
            aria-label="選擇圖示" disabled={locked} onClick={event => icon(job, event.currentTarget)}>{job.icon || '📋'}</button></div>
          <label>職稱<input value={job.title} disabled={locked} aria-invalid={invalid}
            data-history-field={field('title')}
            onChange={event => setJob(job.id, { title: event.target.value })} /></label>
          <label>分類<select value={currentCategory} disabled={locked}
            data-history-field={field('category')}
            onChange={event => setJob(job.id, { category: event.target.value })}>
            {!Object.hasOwn(jobCategories, currentCategory) && <option value={currentCategory}>{currentCategory}</option>}
            {Object.entries(jobCategories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>薪資<input type="number" min="0" max="100000" step="1" value={job.salary}
            data-history-field={field('salary')}
            disabled={locked} onChange={event => setJob(job.id, { salary: event.target.value })} /></label>
          <label>週期<select value={job.cycle} disabled={locked} data-history-field={field('cycle')}
            onChange={event => setJob(job.id, { cycle: event.target.value })}>
            {Object.entries(JOB_CYCLES).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
          </select></label>
          <div className="ppt-settings__icon"><span>指派村民</span>{job.id === dutyId
            ? <span className="ppt-settings__duty">照布告欄的名單</span>
            : <button className="ppt-button" type="button" disabled={locked} data-history-field={field('assignees')}
              onClick={event => assign(job, event.currentTarget)}>
              {job.assignee_ids.map(id => students.get(id)?.name ?? (destination ? '—' : id)).join('、') || '未指派'}
            </button>}
          </div>
          <button className="ppt-button" type="button" disabled={disabled} data-history-field={field('disabled')}
            onClick={() => setJob(job.id, { disabled: !job.disabled })}>{job.disabled ? '重新啟用' : '停用'}</button>
          {target && <SettingsHistoryOriginal destination={destination} row />}
        </section>
      })}
    </div>
    <button type="button" className="ppt-button" disabled={disabled} onClick={() =>
      setJob(crypto.randomUUID(), { title: '', salary: 0, cycle: 'weekly', category: 'other', icon: null, disabled: false, assignee_ids: [] })
    }>新增職務</button>
  </>
}
