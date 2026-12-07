import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { openNestedDialog } from '../nested/nested-dialog.js'
import SquadFlag from '../plaza/SquadFlag.jsx'
import { useSquadData } from './squad-data.js'
import { editSquad, moveSquadMembers, rebaseSquadDraft, squadOf, squadOperations, startSquadDraft, SQUAD_CODES, unassignedMembers, visibleUnassigned } from './squad-model.js'
import './squad-management.css'

const UNASSIGNED = 'unassigned'

export function ConnectedSquadManagement({ db, scope, close, isActive, destination, originalText }) {
  const data = useSquadData({ db, scope, isActive })
  return <SquadManagement {...data} close={close} destination={destination} originalText={originalText} />
}

function VillagerName({ student }) {
  return <span className="ppt-squad-management__villager">
    {student.seat != null && <span className="ppt-squad-management__seat">{student.seat}</span>}
    <span>{student.name}</span>
  </span>
}

function MemberPreview({ students }) {
  if (!students.length) return <span className="ppt-squad-management__muted">尚無成員</span>
  return (
    <span className="ppt-squad-management__preview">
      {students.slice(0, 8).map(student => <VillagerName key={student.id} student={student} />)}
      {students.length > 8 && <span>+{students.length - 8}</span>}
    </span>
  )
}

function SquadList({ draft, unassigned, openEdit, buttons, destination }) {
  return (
    <>
      <div className="ppt-squad-management__grid">
        {SQUAD_CODES.map(code => {
          const squad = squadOf(draft, code)
          return (
            <button key={code} type="button" className="ppt-button ppt-squad-management__card"
              data-history-destination={destination?.codes?.includes(code) || undefined}
              ref={node => { buttons.current[code] = node }} onClick={() => openEdit(code)}>
              <span className="ppt-squad-management__card-heading">
                <SquadFlag flag={code.toLowerCase()} />
                <strong>{squad.displayName}</strong>
                <span className="ppt-squad-management__count">{squad.members.length} 位成員</span>
              </span>
              {squad.leader && <span className="ppt-squad-management__muted">組長 {squad.leader.name}</span>}
              <MemberPreview students={squad.members} />
            </button>
          )
        })}
      </div>
      <section className="ppt-squad-management__unassigned" data-history-destination={destination?.unassigned || undefined}>
        <h3>待分配村民 <span className="ppt-squad-management__muted">{unassigned.length} 人</span></h3>
        <MemberPreview students={unassigned} />
      </section>
    </>
  )
}

function SquadEditor({ squad, unassigned, search, setSearch, selected, toggle, write, move, clear, nameInput, leaderInput, busy, originalText }) {
  const { code, name, displayName, members, leader } = squad
  const available = visibleUnassigned(unassigned, search)
  const checked = new Set(unassigned.filter(student => selected.has(student.id)).map(student => student.id))
  return (
    <>
      <p className="ppt-squad-management__subtitle">正在編輯：{displayName}</p>
      {originalText && <p className="ppt-history-original">{originalText}</p>}
      <div className="ppt-squad-management__edit">
        <section className="ppt-squad-management__pane">
          <div className="ppt-squad-management__pane-heading">
            <h3>{displayName}</h3>
            <button type="button" className="ppt-button ppt-button--caution" disabled={busy || !members.length}
              onClick={event => clear(event.currentTarget)}>清空成員</button>
          </div>
          <label>小隊名稱
            <input ref={nameInput} value={name} disabled={busy} onChange={event => write({ name: event.target.value })} />
          </label>
          <label>組長
            <select ref={leaderInput} value={leader?.id ?? ''} disabled={busy}
              onChange={event => write({ leader: event.target.value || null })}>
              <option value="">無組長</option>
              {members.map(student => <option key={student.id} value={student.id}>{student.name}</option>)}
            </select>
          </label>
          <h4>目前成員 {members.length} 人</h4>
          {members.length === 0 && <p className="ppt-squad-management__muted">這個小隊還沒有成員</p>}
          {members.map(student =>
            <div className="ppt-squad-management__member" key={student.id}>
              <VillagerName student={student} />
              {leader?.id === student.id && <span className="ppt-squad-management__leader">組長</span>}
              <button type="button" className="ppt-button" disabled={busy} aria-label={`移出小隊 ${student.name}`}
                onClick={() => move(code, UNASSIGNED, new Set([student.id]))}>移出</button>
            </div>
          )}
        </section>
        <section className="ppt-squad-management__pane">
          <h3>待分配村民</h3>
          <input type="search" aria-label="搜尋" placeholder="搜尋村民姓名或座號" value={search} disabled={busy}
            onChange={event => setSearch(event.target.value)} />
          {available.length === 0 && <p className="ppt-squad-management__muted">
            {unassigned.length ? '找不到符合的村民' : '所有村民都已分配到小隊'}
          </p>}
          {available.map(student =>
            <label className="ppt-squad-management__choice" key={student.id}>
              <input type="checkbox" checked={checked.has(student.id)} disabled={busy} onChange={() => toggle(student.id)} />
              <VillagerName student={student} />
              <span className="ppt-squad-management__muted">待分配</span>
            </label>
          )}
          <button type="button" className="ppt-button ppt-button--primary ppt-squad-management__move" disabled={busy || !checked.size}
            onClick={() => move(UNASSIGNED, code, checked)}>移入 {displayName}（{checked.size} 人）</button>
        </section>
      </div>
    </>
  )
}

export default function SquadManagement({ snapshot, close, save, notCreated = false, pending = false, rejectionKey = '', readFailed = false,
  destination, originalText }) {
  const reason = useClassWritePolicy()?.reason
  const [draft, setDraft] = useState(null)
  const [code, setCode] = useState(destination?.code ?? null)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [problem, setProblem] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const nameInput = useRef(null)
  const leaderInput = useRef(null)
  const buttons = useRef({})
  const focus = useRef(null)
  const seenRejection = useRef('')
  const scroll = useRef(null)
  const current = draft ?? (snapshot && startSquadDraft(snapshot))
  const hasSnapshot = Boolean(current)
  const squad = code && current ? squadOf(current, code) : null
  const unassigned = current ? unassignedMembers(current) : []

  useLayoutEffect(() => {
    if (!hasSnapshot || !destination) return
    const frame = requestAnimationFrame(() => {
      const field = destination.field === 'leader' ? leaderInput.current : nameInput.current
      const node = destination.code ? field : buttons.current[destination.codes?.[0]]
      node?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [hasSnapshot, destination])

  useEffect(() => {
    if (!rejectionKey || !snapshot || seenRejection.current === rejectionKey) return
    seenRejection.current = rejectionKey
    setDraft(previous => previous && rebaseSquadDraft(previous, snapshot))
  }, [rejectionKey, snapshot])

  useLayoutEffect(() => {
    const target = focus.current
    if (!target) return
    focus.current = null
    scroll.current.scrollTop = 0
    const node = code ? nameInput.current : buttons.current[target]
    node?.focus()
  }, [code])

  function openEdit(next) {
    if (busy.current) return
    focus.current = next
    setCode(next)
    setSearch('')
    setSelected(new Set())
  }

  function returnToList() {
    if (!code) return
    focus.current = code
    setCode(null)
    setSearch('')
    setSelected(new Set())
  }

  function change(update) {
    if (reason || notCreated) return
    setDraft(previous => update(previous ?? startSquadDraft(snapshot)))
    setProblem('')
  }

  function toggle(id) {
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function move(from, to, ids) {
    change(previous => moveSquadMembers(previous, from, to, ids))
    if (from === UNASSIGNED) setSelected(new Set())
  }

  function clear(returnFocus) {
    openNestedDialog({
      title: `確定要將「${squad.displayName}」的所有成員移出嗎？`, returnFocus,
      content: ({ close: dismiss }) => (
        <NestedActions>
          <NestedButton onClick={dismiss}>取消</NestedButton>
          <NestedButton primary onClick={() => {
            move(code, UNASSIGNED, new Set(squad.members.map(student => student.id)))
            dismiss()
            // 清空後原按鈕停用，將焦點放在編輯欄位。
            requestAnimationFrame(() => nameInput.current?.focus())
          }}>清空成員</NestedButton>
        </NestedActions>
      ),
    })
  }

  async function submit() {
    if (busy.current || reason || notCreated || readFailed || !current) return
    const { items, problem: invalid } = squadOperations(current)
    if (invalid) {
      setProblem(invalid)
      return
    }
    if (items.length === 0) {
      setDraft(null)
      if (code) returnToList()
      else close()
      return
    }

    busy.current = true
    setSaving(true)
    setProblem('')
    try {
      const result = await save(items, current)
      if (result.kind === 'inactive') return
      if (result.kind === 'created') {
        setDraft(null)
        if (code) returnToList()
        else close()
      } else if (result.kind === 'stale_state') {
        setDraft(result.draft)
        setProblem('小隊資料有更新，請確認後再儲存。')
      } else if (result.code === 'CLASS_NOT_CREATED') {
        setProblem('這個班沒有建成，不能再記。請到設定清除，或等班級建好')
      } else {
        setProblem('小隊變更沒有存到這台裝置，請再試一次。')
      }
    } catch {
      setProblem('小隊變更沒有存到這台裝置，請再試一次。')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  const notice = reason || problem || (rejectionKey ? '有小隊變更沒送成。' :
    notCreated ? '這個班沒有建成，不能再記' : readFailed ? '小隊資料有更新，請確認後再儲存。' : pending ? '待送' : '')

  return (
    <div className="ppt-squad-management">
      <div className="ppt-squad-management__scroll" ref={scroll}>
        {!current ? !readFailed && <p role="status">載入中</p> : squad ?
          <SquadEditor squad={squad} unassigned={unassigned} search={search} setSearch={setSearch}
            selected={selected} toggle={toggle} write={patch => change(previous => editSquad(previous, code, patch))}
            move={move} clear={clear} nameInput={nameInput} leaderInput={leaderInput} busy={saving || Boolean(reason) || notCreated}
            originalText={destination?.code === code ? originalText : undefined} /> :
          <>
            {destination?.codes && originalText && <p className="ppt-history-original">{originalText}</p>}
            <SquadList draft={current} unassigned={unassigned} openEdit={openEdit} buttons={buttons} destination={destination} />
          </>}
      </div>
      {notice && <p className="ppt-squad-management__notice" role={problem || rejectionKey || notCreated || readFailed ? 'alert' : 'status'}>{notice}</p>}
      <footer className="ppt-squad-management__footer">
        {code && <button type="button" className="ppt-button" disabled={saving} onClick={returnToList}>返回列表</button>}
        <button type="button" className="ppt-button" disabled={saving} onClick={close}>取消</button>
        <button type="button" className="ppt-button ppt-button--primary" onClick={submit}
          disabled={!current || saving || Boolean(reason) || notCreated || readFailed}>儲存變更</button>
      </footer>
    </div>
  )
}
