import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useState } from 'react'
import { appStore, PAGES } from '../app/app-store.js'
import { useProjectedRows } from '../app/use-app.js'
import { projectors } from '../ops/index.js'
import DateField from '../ui/DateField.jsx'
import { changedTaskFields, editSnapshot, saveTaskEdit, TASK_EDIT_LABELS } from './edit-task.js'
import { validPublishDate } from './publish-task.js'
import { taskName } from './today-model.js'
import TaskField from './TaskField.jsx'

const hint = '寫座號，不寫姓名或綽號'
const messages = {
  changed: '班級資料已更新',
  not_created: '這個班沒有建成，不能再記',
  save_failed: '存不進這台裝置',
}

export default function EditTaskForm({ card, db, scope, beginWrite, finishWrite, close, requireWorkPage = true, originalText }) {
  const reason = useClassWritePolicy(scope)?.reason
  const { taskId, edit: snapshot, taskTypes } = card
  const [values, setValues] = useState(() => ({ ...snapshot.value, page_text: snapshot.value.page_text ?? '' }))
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const projected = useProjectedRows(projectors)
  const existing = projected?.rows.find(row => row.entity === 'task' && row.key.task_id === taskId)
  const options = [...new Set([snapshot.value.task_type, ...taskTypes])]
  const input = { title: values.title === snapshot.value.title ? values.title : values.title.trim(),
    task_type: values.task_type, page_text: values.page_text === (snapshot.value.page_text ?? '')
      ? values.page_text || null : values.page_text.trim() || null, due_on: values.due_on }
  const canSave = !reason && db && scope && input.title.trim() && validPublishDate(input.due_on) &&
    failure !== 'not_created' && failure !== 'changed' && (!projected || editSnapshot(existing)) &&
    Object.keys(changedTaskFields(input, snapshot.value)).length > 0

  function change(field) {
    return event => setValues(previous => ({ ...previous, [field]: event.target.value }))
  }

  async function submit(event) {
    event.preventDefault()
    if (!canSave) return
    const isCurrent = () => {
      const state = appStore.getState()
      return (!requireWorkPage || state.page === PAGES.work) && state.db === db && state.scope === scope &&
        state.login?.accountId === scope.accountId
    }
    if (!isCurrent() || !beginWrite()) return
    setBusy(true)
    setFailure(null)
    const result = await saveTaskEdit({ db, scope, taskId, snapshot, input, isCurrent })
    finishWrite()
    if (!isCurrent()) return
    if (result === 'created') {
      const moved = input.due_on !== snapshot.value.due_on
      if (moved) card.onDeadlineChanged?.({ db, scope, name: taskName(input), dueOn: input.due_on })
      close(moved)
    }
    else {
      setBusy(false)
      setFailure(result)
    }
  }

  const control = 'ppt-today-form__input'
  return (
    <form className="ppt-today-form ppt-today-form--edit" onSubmit={submit}>
      {originalText && <p className="ppt-today-form__original">{originalText}</p>}
      <TaskField label={TASK_EDIT_LABELS.title} hint={hint} explicit>
        <input type="text" data-task-edit-title className={control}
          value={values.title} onChange={change('title')} disabled={busy || Boolean(reason)} />
      </TaskField>
      <TaskField label={TASK_EDIT_LABELS.task_type} explicit>
        <select className={control} value={values.task_type} onChange={change('task_type')} disabled={busy || Boolean(reason)}>
          {options.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      </TaskField>
      <TaskField label={TASK_EDIT_LABELS.page_text} hint={hint} explicit>
        <input type="text" className={control} placeholder="可空白"
          value={values.page_text} onChange={change('page_text')} disabled={busy || Boolean(reason)} />
      </TaskField>
      <TaskField label={TASK_EDIT_LABELS.due_on} explicit>
        <DateField className={control} value={values.due_on} onChange={due_on => setValues(previous => ({ ...previous, due_on }))} disabled={busy || Boolean(reason)} />
      </TaskField>
      {(reason || failure) && <div role="alert">{reason || messages[failure] || failure}</div>}
      <div className="ppt-today-form__actions">
        <button type="button" className="ppt-today-btn" onClick={() => close(false)} disabled={busy}>取消</button>
        <button type="submit" className="ppt-today-btn ppt-today-btn--primary" disabled={!canSave || busy}>儲存變更</button>
      </div>
    </form>
  )
}
