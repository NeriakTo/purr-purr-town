import { useId, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { classWriteMessages } from '../data/class-write-policy.js'
import { addVillagerWithAvatar } from './add-villager-avatar.js'
import { StorageError } from '../storage/queue-storage.js'
import './add-villager.css'

const invalidSeat = '座號須為 1 至 999 的整數。'
const seatTaken = '這個座號已有村民使用。'
const saveFailed = '送出失敗，請再試一次。'

export default function AddVillagerForm({ db, scope, groups, initialPolicy, request, isCurrent, close }) {
  const id = useId()
  const policy = useClassWritePolicy(scope) ?? initialPolicy
  const [name, setName] = useState('')
  const [seat, setSeat] = useState('')
  const [group, setGroup] = useState('')
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const readOnly = Boolean(policy?.reason)
  const errorFor = field => failure?.field === field ? failure.message : undefined

  function fieldError(field) {
    return errorFor(field) && <p id={id + field} className="ppt-add-villager__error" role="alert">{errorFor(field)}</p>
  }

  function edit(field, setter, event) {
    setter(event.target.value)
    if (failure?.field === field) setFailure(null)
  }

  async function submit(event) {
    event.preventDefault()
    if (!db || !scope || !policy || readOnly || request.pending || !isCurrent()) return
    const trimmed = name.trim()
    const number = Number(seat)
    if (!trimmed) return setFailure({ field: 'name', message: '請填寫村民姓名。' })
    if (!/^\d+$/.test(seat) || number < 1 || number > 999) return setFailure({ field: 'seat_number', message: invalidSeat })

    request.pending = true
    setBusy(true)
    setFailure(null)
    const runtime = getSyncRuntime()
    try {
      const result = await addVillagerWithAvatar(db, scope, {
        name: trimmed, seat_number: number, ...(group && { group_key: group }),
      }, {
        randomUUID: () => globalThis.crypto.randomUUID(),
        now: Date.now,
        ...runtime?.operationOptions,
        afterCreateInTransaction() {
          if (!isCurrent()) throw new StorageError('STALE_CLASS', saveFailed)
        },
      })
      if (result.kind === 'created') {
        if (isCurrent()) close()
        void appStore.notifyDataChanged()
        runtime?.wake()
      } else if (isCurrent()) {
        if (result.kind === 'seat_taken') setFailure({ field: 'seat_number', message: seatTaken })
        else if (result.kind === 'invalid_input') setFailure({ field: result.field, message: result.message })
        else setFailure({ message: classWriteMessages[result.code] ?? saveFailed })
      }
    } catch {
      if (isCurrent()) setFailure({ message: saveFailed })
    } finally {
      request.pending = false
      if (isCurrent()) setBusy(false)
    }
  }

  return <form aria-label="新增村民" className="ppt-add-villager" onSubmit={submit}>
    <label className="ppt-add-villager__field">村民姓名
      <input name="villager-name" value={name} onChange={event => edit('name', setName, event)} disabled={readOnly || busy}
        aria-invalid={Boolean(errorFor('name'))} aria-describedby={errorFor('name') ? id + 'name' : undefined} />
    </label>
    {fieldError('name')}
    <label className="ppt-add-villager__field">座號
      <input name="seat" inputMode="numeric" value={seat} onChange={event => edit('seat_number', setSeat, event)} disabled={readOnly || busy}
        aria-invalid={Boolean(errorFor('seat_number'))} aria-describedby={errorFor('seat_number') ? id + 'seat_number' : undefined} />
    </label>
    {fieldError('seat_number')}
    <label className="ppt-add-villager__field">所屬小隊
      <select value={group} onChange={event => edit('group_key', setGroup, event)} disabled={readOnly || busy}
        aria-invalid={Boolean(errorFor('group_key'))} aria-describedby={errorFor('group_key') ? id + 'group_key' : undefined}>
        <option value="">待分配</option>
        {groups.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
      </select>
    </label>
    {fieldError('group_key')}
    {policy?.reason ? <p role="status">{policy.reason}</p> : failure && !failure.field && <p role="alert">{failure.message}</p>}
    <div className="ppt-add-villager__actions">
      <button type="button" className="ppt-button" disabled={busy} onClick={close}>取消</button>
      <button type="submit" className="ppt-button ppt-button--primary" disabled={!policy || readOnly || busy}>新增</button>
    </div>
  </form>
}
