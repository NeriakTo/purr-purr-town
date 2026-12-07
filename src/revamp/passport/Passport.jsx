import { createElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { correctionRoster, trackedCorrections } from '../correction/correction-model.js'
import { openCorrectionRoundForm } from '../correction/correction-round-dialogs.js'
import { classWriteMessages } from '../data/class-write-policy.js'
import { useViewedDay } from '../journal/viewed-day.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { SET_CORRECTION_DUE } from '../ops/correction.definitions.js'
import { createUndoOperation } from '../ops/undo.js'
import { ensurePinUnlocked } from '../pin/ensure-pin.js'
import { pinGate } from '../pin/pin-gate.js'
import { appStore } from '../app/app-store.js'
import { activeOverviewClass } from '../task-overview/task-overview-data.js'
import { sameVersion } from '../task-overview/task-overview-write.js'
import { openUndoBlocked } from '../undo-blocked/open-undo-blocked.js'
import HistoryResult from '../village-history/HistoryResult.jsx'
import { legacyQuestionEffect } from '../village-history/history-data.js'
import { HISTORY_CHANGED, staleHistory } from '../village-history/history-write.js'
import { useLegacyEffectChange } from '../village-history/use-legacy-effect-change.js'
import PassportBackpack from './PassportBackpack.jsx'
import PassportEdit from './PassportEdit.jsx'
import PassportPassbook, { PassportCorrection } from './PassportPassbook.jsx'
import PassportTasks from './PassportTasks.jsx'
import PassportUse from './PassportUse.jsx'
import { activePassport, currentPassportEdit, lookupPassportCorrectionReceipt, readPassport, refreshPassport, usePassportData, usePassportOffline,
  usePassportSettlements, writePassport } from './passport-data.js'
import { CANCEL, UNDO, confirmationChange, correctionConflictPaths, correctionEvidence, correctionPlan,
  correctionRefund, passportCorrectionRows } from './passport-correction.js'
import { changedEditFields, editFields, editOperationLabel, editPlan, LOCKED, monthDay, passportModel, submissionPlan } from './passport-model.js'
import { taskUndoConflicts } from './passport-undo.js'
import { passbookConflicts, passbookConflictPaths } from './passbook-conflicts.js'
import { passbookModel, undoUseTarget } from './passbook-model.js'
import { checkinRefundAmount, checkinSaveReason } from './checkin-correction.js'
import { usePassbook } from './use-passbook.js'
import './passport.css'
import './passbook.css'

function PassportConfirm({ scope, label, action, close, writes }) {
  const reason = useClassWritePolicy(scope)?.reason
  const blocked = writes && Boolean(reason)
  return <>
    {blocked && <p role="status">{reason}</p>}
    <NestedActions>
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={blocked} onClick={() => { close(); action() }}>{label}</NestedButton>
    </NestedActions>
  </>
}

const TABS = [['tasks', '任務'], ['passbook', '存摺與操作'], ['edit', '編輯資料']]
const ERRORS = {
  changed: '資料已更新，請核對變更。',
  invalid_name: '請填寫村民姓名。',
  invalid_seat: '座號須為 1 至 999 的整數。',
  seat_taken: '這個座號已有村民使用。',
  invalid_input: '有欄位未填寫或超出字數限制。',
  legacy_restricted: '這批任務有舊資料，未記請假。',
  not_created: LOCKED,
  save_failed: '變更未能儲存在這台裝置。',
}

export default function Passport({ scope, db, studentId, bindClose, trackChild, supplement, transactionId, taskId, correctionId,
  originalText, itemId, initialTab, editField }) {
  const { date, today } = useViewedDay()
  const offline = usePassportOffline()
  const data = usePassportData(db, scope, studentId)
  const events = usePassportSettlements(scope)
  const [tab, setTab] = useState(initialTab === 'edit' ? 'edit' : transactionId ? 'passbook' : 'tasks')
  const [destination, setDestination] = useState(() => transactionId ? { kind: 'transaction', id: transactionId } : null)
  const [backpackDestination, setBackpackDestination] = useState(() => itemId ? { id: itemId, fromHistory: true } : null)
  const [edit, setEdit] = useState(null)
  const [failure, setFailure] = useState(null)
  const [saved, setSaved] = useState([])
  const [correctionFocus, setCorrectionFocus] = useState(() => correctionId ? { id: correctionId } : null)
  const [correctionWrites, setCorrectionWrites] = useState(new Map())
  const [correctionFailures, setCorrectionFailures] = useState(new Map())
  const [lookupReceipts, setLookupReceipts] = useState(new Map())
  const [editConflict, setEditConflict] = useState(false)
  const [savedEdit, setSavedEdit] = useState(null)
  const [busy, setBusy] = useState(false)
  const [editSavedId, setEditSavedId] = useState(null)
  const cancelAvatarPicker = useRef(null)
  const writing = useRef(false)
  const editChildren = useRef(new Set())
  const tabId = useId()
  const tabs = useRef({})
  const taskPanel = useRef(null)
  const shownConflicts = useRef(new Set())
  const rereadCorrections = useRef(new Set())
  const focusedCorrection = useRef(null)
  const model = useMemo(() => data && passportModel(data, studentId, date, today, taskId), [data, studentId, date, today, taskId])
  const book = useMemo(() => model && passbookModel(data, studentId, model), [data, studentId, model])
  const passbook = usePassbook({ db, scope, studentId, date, today, model, data, book, events })
  const latest = useRef(null)
  useLayoutEffect(() => { latest.current = { book, model, passbook } })
  useLayoutEffect(() => () => { latest.current = null }, [])
  const taskContext = { db, scope, isActive: () => Boolean(latest.current) && activeOverviewClass(db, scope) }
  const legacy = useLegacyEffectChange(taskContext, data, events)
  const conflicts = model ? taskUndoConflicts(data, studentId, model) : []
  const locked = Boolean(data?.writeReason || data?.state.notCreated)
  const draft = edit?.draft ?? (model && editFields(model.student))
  const changes = edit ? changedEditFields(edit.base, edit.draft) : []
  const dirty = changes.length > 0
  const correctionConflicts = new Map()
  const correctionFeedback = new Map()
  const correctionRows = useMemo(() => model ? passportCorrectionRows(data, model.corrections, {
    focusedId: correctionFocus?.id, retained: new Set([...correctionWrites.keys(), ...correctionFailures.keys()]),
    lookup: lookupReceipts,
  }) : [], [model, data, correctionFocus, correctionWrites, correctionFailures, lookupReceipts])
  const correctionActive = ['enrolled', 'home_study'].includes(model?.student.enrollment_status)
  const trackedRounds = useMemo(() => {
    if (!data) return new Map()
    const roster = correctionRoster(data.rows.filter(row => row.key.student_id === studentId))
    const groups = trackedCorrections(data.rows, roster, data.queue, { operations: data.operations })
    return new Map(groups.flatMap(group => [...group.entries, ...group.ended].map(entry => [entry.id, entry])))
  }, [data, studentId])

  if (model) {
    const evidence = correctionEvidence(data)
    for (const record of data.attention) {
      if (record.operation?.type !== UNDO || record.code !== 'UNDO_CONFLICT') continue
      const original = evidence.confirmed.get(record.operation.payload.target_op_id)
      const id = original?.payload.correction_id
      if (!id || !model.corrections.some(item => item.id === id)) continue
      if ((correctionConflicts.get(id)?.movedAt ?? -1) <= (record.movedAt ?? 0)) {
        correctionConflicts.set(id, { ...record, current: record.current ?? record.receipt?.current })
      }
    }
    for (const [id, operation] of correctionWrites) {
      const round = model.corrections.find(item => item.id === id)
      if (!round) continue
      const event = events[operation.op_id]
      const committed = event?.outcome === 'committed' || data.operations.some(item => item.op_id === operation.op_id) ||
        data.confirmed.some(item => item.entity === 'correction' && item.key.correction_id === id && item.last_op_id === operation.op_id)
      // 像 ALREADY_UNDONE 的定案會移出佇列並要求重讀，沒有 needsAttention 或成立通知。
      const removed = data.dataVersion >= operation.observedVersion && !data.queue.some(item => item.op_id === operation.op_id)
      const failed = data.attention.some(item => item.op_id === operation.op_id) ||
        ['rejected', 'programmer_error', 'cancelled', 'held'].includes(event?.outcome) || removed
      if (committed) correctionFeedback.set(id, { outcome: 'committed', type: operation.type,
        refunds: correctionRefund(operation, event, round, book) })
      else if (failed) correctionFeedback.set(id, { failure: ERRORS.changed })
    }
  }
  for (const [id, failure] of correctionFailures) correctionFeedback.set(id, { failure })

  function confirm({ title, label, opener, action, writes = true }) {
    const id = openNestedDialog({
      title, returnFocus: opener,
      content: ({ close }) => <PassportConfirm {...{ scope, label, action, close, writes }} />,
    })
    trackChild(id)
    if (tab === 'edit') editChildren.current.add(id)
  }

  function leave(action, opener) {
    if (!dirty) return action()
    confirm({
      title: '捨棄未儲存的變更？', label: '捨棄變更', opener, writes: false,
      action: () => { setEdit(null); setEditConflict(false); setFailure(null); action() },
    })
  }

  useLayoutEffect(() => {
    bindClose((close, viaEscape) => {
      if (writing.current) return
      if (viaEscape && cancelAvatarPicker.current) { cancelAvatarPicker.current(); return }
      const menu = taskPanel.current?.querySelector('[data-correction-more][aria-expanded="true"]')
      if (menu) { menu.focus(); menu.click(); return }
      leave(close, document.activeElement)
    })
  })

  useLayoutEffect(() => pinGate.subscribeLocked(accountId => {
    if (tab !== 'edit' || scope?.accountId !== accountId) return
    for (const id of editChildren.current) dialogStack.closeTree(id)
    editChildren.current.clear()
    setTab('tasks')
    setEdit(null)
    setEditConflict(false)
    setFailure(null)
    setSavedEdit(null)
  }), [scope, tab])

  async function select(next, opener, keyboard = false) {
    if (tab === next) return
    if (next === 'edit') {
      const { login } = appStore.getState()
      const allowed = await ensurePinUnlocked({ db, scope: { ...scope, teacherName: login?.teacherName },
        reason: '編輯資料', returnFocus: opener })
      if (!allowed || !opener?.isConnected) return
    }
    leave(() => {
      setDestination(null)
      setTab(next)
      setEdit(null)
      setEditConflict(false)
      setFailure(null)
      if (keyboard) requestAnimationFrame(() => tabs.current[next]?.focus())
    }, opener)
  }

  function onTabKey(event) {
    const key = event.key
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
    event.preventDefault()
    const index = TABS.findIndex(([key]) => key === tab)
    const next = key === 'Home' ? 'tasks' : key === 'End' ? 'edit' :
      TABS[(index + (key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length][0]
    select(next, event.currentTarget, true)
  }

  async function save(plan, { single, labels, checkin = false, taskWrite = false, editing = false } = {}) {
    if (!db || !scope || locked || writing.current) return
    writing.current = true
    setBusy(true)
    setFailure(null)
    const result = await writePassport({
      db, scope, studentId, plan, single, taskContext: taskWrite ? taskContext : undefined, editing,
    })
    if (taskWrite && !taskContext.isActive()) return result
    if (editing && (!latest.current || !await currentPassportEdit(db, scope).catch(() => false) || !latest.current)) {
      writing.current = false
      return
    }
    if (result.kind === 'created') {
      setSaved(result.operations.map(operation => ({
        operation, checkin, label: labels?.get(operation.payload.task_id) ?? editOperationLabel(operation),
      })))
    } else if (result.kind !== 'ready' && result.kind !== 'busy') {
      setFailure(result.kind)
      if (result.kind === 'changed') getSyncRuntime()?.requestRead(scope)
    }
    writing.current = false
    setBusy(false)
    return result
  }

  async function persistEdit() {
    const result = await save(snapshot => {
      const fresh = passportModel(snapshot, studentId, date, today)
      return fresh ? editPlan(studentId, edit.base, edit.draft, editFields(fresh.student), fresh.students) : { kind: 'changed' }
    }, { editing: true })
    if (result?.kind === 'created') {
      setSavedEdit(edit.draft)
      setEditSavedId(result.operations[0].op_id)
    }
    if (result?.kind === 'changed') setEditConflict(true)
    if (result?.kind === 'created' || result?.kind === 'ready') setEdit(null)
  }

  function onSave(opener) {
    if (!dirty || locked || writing.current) return
    const enrollment = edit.draft.enrollment_status
    if (edit.base.enrollment_status !== enrollment && ['transferred', 'archived'].includes(enrollment)) {
      const label = enrollment === 'transferred' ? '轉出' : '封存'
      confirm({ title: '確定要' + label + '「' + model.student.name + '」嗎？', label, opener, action: persistEdit })
    } else void persistEdit()
  }

  function legacyBasis(task, student = model.student) {
    return {
      card: { id: task.id, title: task.title, published: task.published, version: task.taskVersion },
      person: { id: studentId, name: student.name, status: task.status, version: task.submissionVersion },
    }
  }

  function canAsk(task) {
    const { card, person } = legacyBasis(task)
    return Boolean(legacyQuestionEffect(data, card, person))
  }

  function askLegacy(task, status, trigger, directed, clearDraft) {
    if (locked || writing.current || !taskContext.isActive() || task.incomplete || task.blocked) return
    const id = legacy.ask({
      ...legacyBasis(task), status, trigger,
      fallback: () => {
        if (!taskContext.isActive()) return null
        const row = taskPanel.current?.querySelector('[data-task-id="' + CSS.escape(task.id) + '"]')
        return row?.querySelector('button[data-ppt-status]:not(:disabled), select:not(:disabled)') ??
          row?.querySelector('h4') ?? tabs.current.tasks
      },
      checkSource(snapshot, expect) {
        const fresh = passportModel(snapshot, studentId, date, today, taskId)
        const checked = directed ? fresh?.checkinTask :
          [...(fresh?.current ?? []), ...(fresh?.history ?? [])].find(item => item.id === task.id)
        if (!checked || checked.incomplete || checked.status !== task.status ||
            !sameVersion(checked.taskVersion, task.taskVersion) ||
            !sameVersion(checked.submissionVersion, task.submissionVersion) ||
            !sameVersion(checked.submissionVersion, expect)) throw staleHistory()
        const { card: current, person: row } = legacyBasis(checked, fresh.student)
        return { current, row: { ...row, restricted: checked.restricted } }
      },
      onSubmit() {
        clearDraft?.()
        setSaved([])
        setFailure(null)
      },
    })
    if (id != null) trackChild(id)
  }

  function mark(ids, status, batch = false) {
    legacy.dismiss()
    setSavedEdit(null)
    const viewed = new Map([...model.current, ...model.history].map(task => [task.id, task]))
    const labels = new Map([...viewed.values()].map(task => [task.id, task.title]))
    return save(snapshot => {
      const fresh = passportModel(snapshot, studentId, date, today)
      if (!fresh) return { kind: 'changed' }
      if (batch && (fresh.current.length !== ids.length || fresh.current.some(row => !ids.includes(row.id)))) return { kind: 'changed' }
      const tasks = [...fresh.current, ...fresh.history]
      for (const id of ids) {
        const current = tasks.find(task => task.id === id)
        const before = viewed.get(id)
        if (!current || !before || current.status !== before.status || (!batch &&
          (!sameVersion(current.taskVersion, before.taskVersion) ||
           !sameVersion(current.submissionVersion, before.submissionVersion)))) return { kind: 'changed' }
      }
      return submissionPlan(studentId, tasks, ids, status)
    }, { labels, taskWrite: true })
  }

  function markTask(task, status, trigger) {
    if (task.status === status) return
    if (task.restricted && status !== 'makeup') askLegacy(task, status, trigger, false)
    else void mark([task.id], status)
  }

  function onBatch(opener) {
    confirm({
      title: date === today ? '確定要將今日所有任務標記為「請假」嗎？' : '確定要將 ' + monthDay(date) + ' 的所有任務標記為「請假」嗎？',
      label: '請假', opener, action: () => mark(model.current.map(task => task.id), 'leave', true),
    })
  }

  async function correctCheckin(base, status, trigger, clearDraft) {
    const current = model.checkinTask
    if (base.restricted && status !== 'makeup') {
      if (current.version !== base.version || current.status !== base.status ||
          !sameVersion(current.taskVersion, base.taskVersion) || !current.restricted) {
        setFailure('changed')
        getSyncRuntime()?.requestRead(scope)
        return 'changed'
      }
      askLegacy(base, status, trigger, true, clearDraft)
      return
    }
    legacy.dismiss()
    setSavedEdit(null)
    const result = await save(snapshot => {
      const task = passportModel(snapshot, studentId, date, today, taskId)?.checkinTask
      if (!task || task.version !== base.version || task.status !== base.status ||
          task.restricted !== base.restricted) return { kind: 'changed' }
      return submissionPlan(studentId, [task], [taskId], status)
    }, { checkin: true, taskWrite: true })
    return result?.kind
  }

  function onUse(item, opener, fallback) {
    const gate = { blocked: false }
    const restoreBackpack = () => requestAnimationFrame(() => {
      if (!opener.isConnected || opener.disabled) fallback.focus({ preventScroll: true })
    })
    const close = () => {
      closeDialog(id)
      restoreBackpack()
    }
    const id = openDialog({
      variant: 'compact', title: '確認核銷', returnFocus: opener,
      onRequestClose: allow => {
        if (gate.blocked) return
        allow()
        restoreBackpack()
      },
      content: createElement(PassportUse, { db, scope, studentId, item, setBlocked: value => { gate.blocked = value }, close }),
    })
    trackChild(id)
  }

  function focusTask(taskId, preferCurrent = true) {
    setTab('tasks')
    requestAnimationFrame(() => {
      const row = [...(taskPanel.current?.querySelectorAll('[data-task-id]') ?? [])]
        .find(element => element.dataset.taskId === taskId)
      const status = preferCurrent && row?.querySelector('button[aria-pressed="true"]:not(:disabled)')
    const destination = status || row?.querySelector('select:not(:disabled), button:not(:disabled)')
      if (destination) destination.focus()
      else if (row) { row.tabIndex = -1; row.focus() }
    })
  }

  function correctionHeading(id) {
    return taskPanel.current?.querySelector('[data-correction-id="' + CSS.escape(id) + '"] h4')
  }

  function editCorrectionDue(round, opener) {
    const entry = trackedRounds.get(round.id)
    if (!entry?.actions.includes(SET_CORRECTION_DUE)) return
    trackChild(openCorrectionRoundForm({
      entry, title: round.title, action: SET_CORRECTION_DUE, db, scope, opener,
      focusRound: () => correctionHeading(round.id),
    }))
  }

  useLayoutEffect(() => {
    if (!correctionFocus || focusedCorrection.current === correctionFocus || tab !== 'tasks') return
    const heading = correctionHeading(correctionFocus.id)
    if (!heading) return
    const frame = requestAnimationFrame(() => {
      if (heading.closest('[inert]')) return
      heading.focus()
      focusedCorrection.current = correctionFocus
    })
    return () => cancelAnimationFrame(frame)
  })

  useEffect(() => {
    const pending = correctionRows.filter(round => round.pending && correctionWrites.get(round.id)?.op_id !== round.pending.op_id)
    if (!pending.length) return
    setCorrectionWrites(new Map([...correctionWrites, ...pending.map(round =>
      [round.id, { ...round.pending, observedVersion: data.dataVersion }])]))
  }, [correctionRows, correctionWrites, data])

  function restoreCorrectionFocus(round, opener) {
    requestAnimationFrame(() => {
      const heading = correctionHeading(round.id)
      if (!heading || heading.closest('[inert]')) return
      const active = document.activeElement
      if (active === opener || active === document.body || active?.matches('[data-ppt-dialog]')) heading.focus()
    })
  }

  async function saveCorrection(round, action, opener) {
    if (locked || writing.current || !correctionActive) return
    writing.current = true
    setBusy(true)
    setCorrectionFailures(previous => {
      const next = new Map(previous)
      next.delete(round.id)
      return next
    })
    try {
      let receipt = round.originalReceipt
      if (action.type === UNDO && round.original && !receipt && !offline) {
        const found = await lookupPassportCorrectionReceipt(db, scope, round.original.op_id).catch(() => undefined)
        if (confirmationChange(found, round.original, round)) {
          receipt = found
          setLookupReceipts(previous => new Map(previous).set(round.original.op_id, found))
        }
      }
      const result = await writePassport({
        db, scope, studentId,
        includeLedger: true, includeCorrections: action.type === UNDO,
        single: action.type === UNDO ? (db, scope, { original, receipt }, options) =>
          createUndoOperation(db, scope, original, options, receipt) : undefined,
        plan: snapshot => correctionPlan(snapshot, passportModel(snapshot, studentId, date, today), round, action, receipt),
      })
      if (result.kind === 'created') {
        const operation = { ...result.operations[0], observedVersion: appStore.getState().dataVersion }
        setCorrectionWrites(previous => new Map(previous).set(round.id, operation))
      } else if (!['busy', 'undo_pending'].includes(result.kind)) {
        const message = {
          missing_confirmation: '查不到原本的訂正紀錄。',
          already_undone: '這筆訂正已改過。',
        }[result.kind] ?? ERRORS.changed
        setCorrectionFailures(previous => new Map(previous).set(round.id, message))
        getSyncRuntime()?.requestRead(scope)
      }
    } finally {
      writing.current = false
      setBusy(false)
      restoreCorrectionFocus(round, opener)
    }
  }

  function cancelCorrection(round, opener, heading) {
    const id = openDialog({
      variant: 'compact', title: '退回這一輪已扣的分？', initialFocus: '[data-correction-cancel]',
      returnFocus: opener,
      onRequestClose: close => {
        close()
        if (!opener?.isConnected || opener.disabled) restoreCorrectionFocus(round, heading)
      },
      content: <NestedActions>
        <button type="button" className="ppt-button" data-correction-cancel onClick={() => dialogStack.requestClose(id)}>取消</button>
        {[true, false].map(refund => <NestedButton key={String(refund)} onClick={() => {
          closeDialog(id)
          void saveCorrection(round, { type: CANCEL, refund }, opener)
        }}>{refund ? '退分' : '不退分'}</NestedButton>)}
      </NestedActions>,
    })
    trackChild(id)
  }

  function showCorrectionConflict(conflict, round, opener) {
    const blocking = conflict.current?.reason === 'open_round_exists'
    const available = correctionConflictPaths(conflict, round, model.corrections, book)
    const paths = []
    const openId = available.open?.id ?? (blocking && typeof conflict.current.correction_id === 'string' ?
      conflict.current.correction_id : null)
    if (openId) paths.push({ pathKey: 'round', text: '沿用現有這一輪', button: '看輪次' })
    if (available.reward) paths.push({ pathKey: 'reward', text: '只退回那筆獎勵', button: '退回這筆' })
    const who = conflict.current?.actor?.name
    const id = openUndoBlocked({
      card: blocking ? 'open-round' : 'correction-changed', subject: round.title,
      now: blocking ? '另有一輪訂正還沒結束' : '後來被改過，原本的動作是訂正',
      note: paths.length ? undefined : '目前不能回復', paths, who: typeof who === 'string' ? who : null,
      returnFocus: opener,
      onPath: async (path, { close }) => {
        if (path === 'round' && !available.open) await refreshPassport(getSyncRuntime(), scope)
        const fresh = await freshPath(id)
        if (!fresh) return
        const target = correctionConflictPaths(conflict, round, fresh.model.corrections, fresh.book)
        if (path === 'round') {
          const current = fresh.model.corrections.find(item => item.id === openId &&
            item.taskId === round.taskId && !item.incomplete)
          if (!current) return
          close()
          setCorrectionFocus({ id: current.id })
          setTab('tasks')
        } else if (path === 'reward' && target.reward) {
          close()
          setDestination({ kind: 'transaction', id: target.reward.root.transaction_id })
          setTab('passbook')
        }
      },
    })
    trackChild(id)
  }

  useEffect(() => {
    for (const [id, operation] of correctionWrites) {
      if (!correctionFeedback.has(id) || rereadCorrections.current.has(operation.op_id)) continue
      rereadCorrections.current.add(operation.op_id)
      getSyncRuntime()?.requestRead(scope)
    }
    if (tab !== 'tasks' || taskPanel.current?.closest('[inert]') || busy) return
    for (const [id, conflict] of correctionConflicts) {
      if (correctionWrites.get(id)?.op_id !== conflict.op_id || shownConflicts.current.has(conflict.op_id)) continue
      const round = correctionRows.find(round => round.id === id)
      if (!round) continue
      shownConflicts.current.add(conflict.op_id)
      showCorrectionConflict(conflict, round, correctionHeading(id))
      break
    }
  })

  function openCorrection(group, opener) {
    const id = openNestedDialog({
      title: '修正交易紀錄', returnFocus: opener,
      content: ({ close }) => (
        <PassportCorrection group={group} close={close} submit={action => latest.current?.passbook.submit(action)} />
      ),
    })
    trackChild(id)
  }

  function refundTarget(conflict, book, snapshot) {
    const target = snapshot.attention.find(record => record.op_id === conflict.id)?.operation?.payload.target_op_id
    return target && book.groups.find(group => group.root.op_id === target &&
      group.taskId === conflict.taskId && group.reverse && group.effectiveAmount < 0 && !group.pending)
  }

  async function freshPath(id) {
    const snapshot = await readPassport(db, scope, studentId).catch(() => null)
    if (!snapshot || !latest.current || !activePassport(db, scope) || dialogStack.getStack().at(-1)?.id !== id) return null
    const model = passportModel(snapshot, studentId, date, today)
    return model && { model, book: passbookModel(snapshot, studentId, model), snapshot }
  }

  function showUndoConflict(conflict, opener) {
    const id = openUndoBlocked({
      ...conflict, returnFocus: opener, canRefund: Boolean(refundTarget(conflict, book, data)),
      onPath: async (path, { close }) => {
        const fresh = await freshPath(id)
        if (!fresh) return
        if (path === 'change-status') {
          const { model } = fresh
          if (![...model.current, ...model.history].some(task => task.id === conflict.taskId)) return
          close()
          focusTask(conflict.taskId, false)
        } else if (path === 'refund-deduction') {
          const group = refundTarget(conflict, fresh.book, fresh.snapshot)
          if (!group) return
          close()
          setDestination({ kind: 'transaction', id: group.root.transaction_id })
          setTab('passbook')
        }
      },
    })
    trackChild(id)
  }

  function showPassbookConflict(conflict, opener) {
    const paths = passbookConflictPaths(conflict, book, model)
    const possible = ['correct-again', 'record-adjustment', 'undo-use', 'manual-add-back']
    const id = openUndoBlocked({
      ...conflict, returnFocus: opener,
      hiddenPaths: possible.filter(path => !paths[path]),
      onPath: async (path, { close }) => {
        const fresh = await freshPath(id)
        if (!fresh) return
        const { book, model } = fresh
        const target = passbookConflictPaths(conflict, book, model)[path]
        if (!target) return
        close()
        if (path === 'undo-use') setBackpackDestination({ id: target })
        else if (path === 'correct-again') {
          setDestination({ kind: 'transaction', id: target.root.transaction_id })
          requestAnimationFrame(() => {
            if (!latest.current || !activePassport(db, scope) || taskPanel.current?.closest('[inert]')) return
            if (!taskPanel.current?.getClientRects().length) return
            const row = taskPanel.current.querySelector('[data-transaction-id="' + CSS.escape(target.root.transaction_id) + '"]')
            openCorrection(target, row ?? opener)
          })
        } else setDestination({ kind: 'manual', ...target })
      },
    })
    trackChild(id)
  }

  function restoreUse(item) {
    const target = undoUseTarget(item, book)
    if (!target) return
    void passbook.submit({
      type: 'op.undo', itemId: item.key.item_id, itemName: item.value.product_name, target, label: '復原使用',
    })
  }

  const results = saved.map(({ operation, label, checkin }) => {
    const id = operation.op_id
    const attention = data?.attention.find(row => row.op_id === id)
    const event = events[id]?.outcome
    const confirmed = event === 'committed' || data?.operations.some(row => row.op_id === id) ||
      (operation.type === 'student.update_profile' && 'avatar' in operation.payload && data?.confirmed.some(row =>
        row.entity === 'student' && row.key.student_id === studentId && row.last_op_id === id))
    const rejected = attention || ['rejected', 'programmer_error', 'cancelled'].includes(event)
    return { id, label, operation, checkin, outcome: confirmed ? '已存好' : rejected ? '沒存成' : '待送', code: attention?.code }
  })
  const ordinaryResults = results.filter(row => !row.checkin)
  const checkinResult = results.find(row => row.checkin)
  const refund = checkinResult?.outcome === '已存好' ? checkinRefundAmount(checkinResult.operation, events[checkinResult.id], book) : 0
  const checkinFeedback = checkinResult && {
    outcome: checkinResult.outcome,
    reason: checkinResult.outcome === '沒存成' ? checkinSaveReason(checkinResult.code, events[checkinResult.id]?.outcome) : null,
    refund,
  }
  const legacyResult = <HistoryResult actions={legacy} onClose={legacy.closeResult} />
  const directedLegacy = legacy.result && legacy.result.taskId === model?.checkinTask?.id

  const rejectedEdit = savedEdit && results.filter(row => row.outcome === '沒存成')
  const latestEdit = model && editFields(model.student)
  const updatedFields = editConflict && edit && latestEdit ? changedEditFields(edit.base, latestEdit) : []
  const conflictFields = editConflict && changes.filter(key => updatedFields.includes(key))

  function reopenEdit() {
    const restored = { ...latestEdit }
    for (const { operation: { type, payload } } of rejectedEdit) {
      if (type === 'student.update_profile') {
        if ('name' in payload) restored.name = savedEdit.name
        if ('seat_number' in payload) restored.seat_number = savedEdit.seat_number
        if ('avatar' in payload) restored.avatar = savedEdit.avatar
      } else if (type === 'student.set_enrollment') restored.enrollment_status = savedEdit.enrollment_status
      else if (type === 'student.set_exempt_rules') restored.rules = savedEdit.rules
    }
    setEdit({ base: latestEdit, draft: restored })
    setSavedEdit(null)
  }

  const rereadKey = results.filter(row => row.outcome === '沒存成' &&
    !(row.operation.type === 'student.update_profile' && 'avatar' in row.operation.payload)).map(row => row.id).join(':')
  const reread = useRef('')
  useLayoutEffect(() => {
    if (!rereadKey || rereadKey === reread.current) return
    reread.current = rereadKey
    getSyncRuntime()?.requestRead(scope)
  }, [rereadKey, scope])

  return (
    <div className="ppt-passport" data-checkin-task={model?.checkinTask?.id}>
      <p className="ppt-passport-subtitle">村民護照</p>
      {model ? (
        <div className="ppt-passport-columns">
          <PassportBackpack model={model} date={date} today={today} locked={locked} offline={offline} onUse={onUse}
            book={book} passbook={passbook} destination={backpackDestination} onRestore={restoreUse} />
          <div className="ppt-passport-main">
            <div role="tablist" aria-label="村民護照" className="ppt-passport-tabs">
              {TABS.map(([key, label]) => (
                <button key={key} type="button" className="ppt-button" role="tab"
                  ref={element => { tabs.current[key] = element }}
                  id={tabId + key}
                  aria-controls={key === tab ? tabId + '-panel' : undefined}
                  aria-selected={tab === key}
                  tabIndex={tab === key ? 0 : -1} onKeyDown={onTabKey}
                  onClick={event => select(key, event.currentTarget)}>{label}</button>
              ))}
            </div>
            {locked && <p className="ppt-passport-notice" role="status">{data?.writeReason || LOCKED}</p>}
            {failure && !(locked && (failure === 'not_created' || failure === data?.writeCode)) &&
              <p role="alert">{ERRORS[failure] ?? classWriteMessages[failure] ?? ERRORS.save_failed}</p>}
            {ordinaryResults.length > 0 && (
              <ul className="ppt-passport-results" aria-live="polite">
                {ordinaryResults.map(({ id, label, outcome, code }) => (
                  <li key={id}>{label} · {outcome}{code === 'STALE_STATE' && '，資料已更新'}</li>
                ))}
              </ul>
            )}
            {tab === 'passbook' && (
              <div aria-live="polite">
                {passbook.results.length > 0 && (
                  <ul className="ppt-passport-results">
                    {passbook.results.map(({ id, label, outcome, attention }) => (
                      <li key={id}>{label} · {outcome}{attention?.code === 'STALE_STATE' && '，資料已更新'}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div role="tabpanel" id={tabId + '-panel'} aria-labelledby={tabId + tab} ref={taskPanel}>
              {tab === 'tasks' ? (
                <>
                {!directedLegacy && legacyResult}
                {data.readGap != null && [...model.current, ...model.history, model.checkinTask].some(task => task?.blocked) &&
                  <p role="status">{HISTORY_CHANGED}</p>}
                {conflicts.map(conflict => (
                  <button type="button" className="ppt-button" key={conflict.id}
                    onClick={event => showUndoConflict(conflict, event.currentTarget)}>
                    {conflict.subject} · 這一筆撤不了
                  </button>
                ))}
                <PassportTasks model={model} date={date} today={today}
                  supplement={import.meta.env.MODE === 'test' ? supplement : undefined}
                  disabled={locked || busy || legacy.busy} onStatus={markTask} onBatch={onBatch} canAsk={canAsk}
                  checkinResult={directedLegacy ? legacyResult : null}
                  onCheckinSave={correctCheckin} checkinFeedback={checkinFeedback}
                  correction={{ rounds: correctionRows, feedback: correctionFeedback, conflicts: correctionConflicts,
                    trackedRounds, destinationId: correctionId, originalText: editField ? undefined : originalText, onEditDue: editCorrectionDue,
                    disabled: !correctionActive, onSave: saveCorrection, onCancel: cancelCorrection,
                    onConflict: showCorrectionConflict }} />
                </>
              ) : tab === 'passbook' ? (
                <PassportPassbook book={book} control={passbook} locked={locked} destination={destination}
                  onCorrect={openCorrection} onTask={focusTask} onBackpack={id => setBackpackDestination({ id })}
                  conflictButtons={passbookConflicts(data, book).map(conflict => (
                    <button type="button" className="ppt-button" key={conflict.id}
                      onClick={event => showPassbookConflict(conflict, event.currentTarget)}>
                      {conflict.subject} · 這一筆撤不了
                    </button>
                  ))} />
              ) : (
                <PassportEdit model={model} draft={draft} disabled={locked || busy} studentId={studentId}
                  destination={editField} originalText={editField ? originalText : undefined}
                  cancelAvatarPicker={cancelAvatarPicker} editSavedId={editSavedId}
                  setDraft={next => { if (!editConflict) setFailure(null); setEdit({ base: edit?.base ?? draft, draft: next }) }}
                  conflictFields={conflictFields} latest={latestEdit}
                  onReview={() => {
                    setEdit({ base: latestEdit, draft: { ...latestEdit, ...Object.fromEntries(changes.map(key => [key, draft[key]])) } })
                    setEditConflict(false)
                    setFailure(null)
                  }}
                  onRestore={!dirty && !locked && rejectedEdit?.length ? reopenEdit : undefined}
                  canSave={dirty && !locked && !busy && !editConflict}
                  onSave={onSave} onCancel={opener => select('tasks', opener)} />
              )}
            </div>
          </div>
        </div>
      ) : data !== undefined ? <p>查不到這位村民的資料。</p> : null}
    </div>
  )
}
