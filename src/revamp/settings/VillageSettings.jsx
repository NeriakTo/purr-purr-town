import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { closeDialog, dialogStack, openDialog } from '../app/dialog-stack.js'
import { readEntryPage, saveEntryPage } from '../app/entry-page.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { spreadsheetErrorMessage } from '../export/load-excel.js'
import { schoolCommentClassKey } from '../ops/settings.definitions.js'
import { requireText } from '../ops/validation.js'
import { ConnectedPayroll } from './PayrollPreview.jsx'
import { canAssign } from './payroll-preview.js'
import { jobAddress, productAddress, readSettings, ruleAddress, settingsAddress } from './settings-data.js'
import { exportConfirmedJobs } from './settings-export.js'
import { changeDraft, draftOperations, rebaseDraft, writeSettings } from './settings-write.js'
import { ClearLocalClassSection } from './ClearLocalClass.jsx'
import { ClassBackup } from './ClassBackup.jsx'
import { GeneralSettings } from './GeneralSettings.jsx'
import { JobSettings } from './JobSettings.jsx'
import { AutomationSettings } from './AutomationSettings.jsx'
import { BehaviorSettings } from './BehaviorSettings.jsx'
import { CommentSettings } from './CommentSettings.jsx'
import { CurrencySettings } from './CurrencySettings.jsx'
import { ShopSettings } from './ShopSettings.jsx'
import { SyncSettings } from './SyncSettings.jsx'
import { AppearanceIcon as LineIcon } from '../ui/AppearanceIcon.jsx'
import './settings.css'

// 後續工作包只需在原順序加入各自的內容元件。
const tabOrder = ['general', 'jobs', 'rules', 'shop', 'currency', 'automation', 'sync', 'comments']
const available = {
  general: { label: '一般設定', Panel: GeneralSettings },
  jobs: { label: '職務設定', Panel: JobSettings },
  rules: { label: '行為規範', Panel: BehaviorSettings },
  shop: { label: '商店設定', Panel: ShopSettings },
  currency: { label: '貨幣設定', Panel: CurrencySettings },
  automation: { label: '自動化設定', Panel: AutomationSettings },
  sync: { label: '雲端同步', Panel: SyncSettings },
  comments: { label: '評語設定', Panel: CommentSettings },
}
function TabIcon({ tab }) {
  const icons = {
    general: <> <path d="M4 7h8.5M16.5 7H20M4 17h2.5M10.5 17H20"/><circle cx="14.5" cy="7" r="2"/><circle cx="8.5" cy="17" r="2"/> </>,
    jobs: <> <rect x="3.5" y="7.5" width="17" height="12" rx="2.5"/><path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5M3.5 12.5h17"/> </>,
    rules: <> <path d="M4 7.2l1.8 1.8L9 5.8M12.5 7.5H20M4 15.7l1.8 1.8L9 14.3M12.5 16H20"/> </>,
    shop: <> <path d="M5.5 8.5h13l-.9 11.5H6.4z"/><path d="M9 8.5V7a3 3 0 0 1 6 0v1.5"/> </>,
    currency: <> <circle cx="9.5" cy="9.5" r="5.5"/><path d="M15.4 9.6a5.5 5.5 0 1 1-5.8 5.8"/> </>,
    automation: <> <path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/> </>,
    sync: <> <path d="M7.5 18.5h9.8a3.9 3.9 0 0 0 .5-7.8A5.6 5.6 0 0 0 7.2 9.4a4.6 4.6 0 0 0 .3 9.1z"/> </>,
    comments: <> <path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-8.5l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 5z"/> </>,
  }
  return <LineIcon>{icons[tab]}</LineIcon>
}
const visibleTabs = tabOrder.filter(id => Object.hasOwn(available, id))
const conflictMessage = '這項設定剛被另一台裝置修改，請確認後再儲存'

function inferSemester() {
  const date = new Date()
  const month = date.getMonth() + 1
  const year = date.getFullYear() - 1911 - (month < 8 ? 1 : 0)
  return year + (month >= 2 && month <= 7 ? '-2' : '-1')
}

export function VillageSettings({ panels, close, save, notice, pending, readFailed, notCreated, writeReason, canSave, busy, pin, backup,
  clearSection, initialTab, destination }) {
  const [selected, setSelected] = useState(visibleTabs.includes(initialTab) ? initialTab : 'general')
  const [overflow, setOverflow] = useState({ before: false, after: false })
  const tablist = useRef(null)
  const prefix = useId()

  const measure = useCallback(element => {
    const before = element.scrollLeft > 1
    const after = element.scrollLeft + element.clientWidth + 1 < element.scrollWidth
    setOverflow(previous => previous.before === before && previous.after === after ? previous : { before, after })
  }, [])

  const track = useCallback(element => {
    tablist.current = element
    if (!element) return
    const observer = new ResizeObserver(() => measure(element))
    observer.observe(element)
    if (initialTab) element.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return () => observer.disconnect()
  }, [initialTab, measure])

  function choose(id, fromKeyboard) {
    setSelected(id)
    const node = tablist.current?.querySelector(`[data-setting-tab="${id}"]`)
    if (fromKeyboard) node?.focus({ preventScroll: true })
    node?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function move(event) {
    const current = visibleTabs.indexOf(selected)
    const next = {
      ArrowLeft: (current + visibleTabs.length - 1) % visibleTabs.length,
      ArrowRight: (current + 1) % visibleTabs.length,
      Home: 0,
      End: visibleTabs.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    choose(visibleTabs[next], true)
  }

  const controls = (direction, label) => <button type="button" className="ppt-button ppt-settings__tab-arrow"
    data-direction={direction < 0 ? 'before' : 'after'}
    onClick={() => tablist.current?.scrollBy({ left: direction * 120 })} aria-label={label}>{direction > 0 ? '›' : '‹'}</button>
  const { Panel } = available[selected]
  const disabled = Boolean(writeReason || notCreated || readFailed || busy)
  return <div className="ppt-settings">
    <div className="ppt-settings__tabbar">
      {overflow.before && controls(-1, '捲到前面的分頁')}
      <div className="ppt-look-tabs ppt-settings__tabs" ref={track} role="tablist" onKeyDown={move}
        onScroll={event => measure(event.currentTarget)}>
        {visibleTabs.map(id => <button type="button" key={id} id={prefix + id} data-setting-tab={id}
          role="tab" aria-selected={selected === id} aria-controls={prefix + 'panel-' + id}
          tabIndex={selected === id ? 0 : -1} className="ppt-look-tab"
          onClick={() => choose(id, false)}><TabIcon tab={id} />{available[id].label}</button>)}
      </div>
      {overflow.after && controls(1, '捲到後面的分頁')}
    </div>
    {visibleTabs.map(id => <div key={id} className={id === 'general' ? 'ppt-settings__scroll ppt-settings__general' : 'ppt-settings__scroll'} id={prefix + 'panel-' + id} role="tabpanel"
      aria-labelledby={prefix + id} hidden={selected !== id}>
      {selected === id && (id === 'sync' ? <SyncSettings /> : <>
        {readFailed && <p role="alert">無法讀取村莊設定，請再試一次</p>}
        {(writeReason || notCreated) && <p role="alert">{writeReason || '這個班沒有建成，不能再記'}</p>}
        {!panels && !readFailed && <p role="status">載入中</p>}
        {panels && <Panel {...panels[id]} disabled={disabled} destination={id === initialTab ? destination : undefined} />}
        {id === 'general' && pin}
      </>)}
      {id === 'general' && backup}
      {id === 'general' && selected === id && clearSection}
    </div>)}
    <footer className="ppt-settings__footer">
      <div className="ppt-settings__messages">
        {notice && <p role="alert">{notice}</p>}
        {pending && <p role="status">待送</p>}
      </div>
      <button type="button" className="ppt-look-btn" onClick={close}>取消</button>
      <button type="button" className="ppt-look-btn ppt-look-btn--primary" onClick={save} disabled={selected === 'sync' || disabled || !canSave}>儲存設定</button>
    </footer>
  </div>
}

export function ConnectedVillageSettings({ db, scope, activeScope, parent, pin, initialTab, productId, originalText, classField, destination }) {
  const { dataVersion } = useAppState()
  const [data, setData] = useState()
  const [draft, setDraft] = useState(() => new Map())
  const [invalidPeriods, setInvalidPeriods] = useState(() => new Set())
  const [readFailed, setReadFailed] = useState(false)
  const [notice, setNotice] = useState('')
  const [conflicts, setConflicts] = useState(() => new Set())
  const [entryPage, setEntryPage] = useState()
  const [entryFailed, setEntryFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [submission, setSubmission] = useState([])
  const [eventAmounts, setEventAmounts] = useState({})
  const [staleRuleAmounts, setStaleRuleAmounts] = useState(() => new Set())
  const reading = useRef(0)
  const writing = useRef(false)
  const entryWrite = useRef(0)
  const scopeIsCurrent = useCallback(() => {
    const state = appStore.getState()
    return state.db === db && state.scope === activeScope && state.login?.accountId === scope.accountId
  }, [activeScope, db, scope.accountId])
  const isActive = useCallback(() => scopeIsCurrent() && dialogStack.getStack().some(entry => entry.id === parent()),
    [scopeIsCurrent, parent])

  const refresh = useCallback(async () => {
    const version = ++reading.current
    try {
      const next = await readSettings(db, scope)
      if (version === reading.current && isActive() && next) {
        setData(next)
        setReadFailed(false)
      }
      return next
    } catch {
      if (version === reading.current && isActive()) setReadFailed(true)
      return undefined
    }
  }, [db, scope, isActive])

  useEffect(() => {
    function checkScope() {
      if (!scopeIsCurrent()) dialogStack.closeTree(parent())
    }
    checkScope()
    return appStore.subscribe(checkScope)
  }, [scopeIsCurrent, parent])
  useEffect(() => { void refresh() }, [dataVersion, refresh])
  useEffect(() => {
    const onReturn = () => { if (!document.hidden && isActive()) void refresh() }
    document.addEventListener('visibilitychange', onReturn)
    return () => document.removeEventListener('visibilitychange', onReturn)
  }, [isActive, refresh])

  useEffect(() => {
    const generation = entryWrite.current
    let active = true
    readEntryPage(db, scope.accountId).then(page => {
      if (active && isActive() && generation === entryWrite.current) setEntryPage(page)
    }, () => {
      if (active && isActive() && generation === entryWrite.current) setEntryFailed(true)
    })
    return () => { active = false }
  }, [dataVersion, db, scope.accountId, isActive])

  const rejected = data?.rejected.filter(record => submission.includes(record.operation.op_id)) ?? []
  const rejectionKey = rejected.map(record => record.operation.op_id).join(',')
  useEffect(() => {
    if (rejectionKey) getSyncRuntime()?.requestRead(scope)
  }, [rejectionKey, scope])

  async function updateEntry(page) {
    const generation = ++entryWrite.current
    const oldPage = entryPage
    setEntryPage(page)
    setEntryFailed(false)
    try {
      await saveEntryPage(db, scope.accountId, page)
      appStore.notifyDataChanged()
    } catch {
      if (isActive() && generation === entryWrite.current) {
        setEntryPage(oldPage)
        setEntryFailed(true)
      }
    }
  }

  const snapshot = data?.predicted
  const entryOf = key => snapshot?.byAddress.get(key)
  const valueOf = key => draft.has(key) ? draft.get(key).value : entryOf(key)?.value
  const keys = [...new Set([...(snapshot?.byAddress.keys() ?? []), ...draft.keys()])]
  const jobs = keys.filter(key => key.startsWith('job:')).map(valueOf)
  function rowsOf(prefix) {
    return keys.filter(key => key.startsWith(prefix + ':') && valueOf(key)).map(key => ({
      ...valueOf(key), id: key.slice(prefix.length + 1), incomplete: entryOf(key)?.incomplete,
      existing: Boolean(entryOf(key)?.value),
      originalInitialStock: entryOf(key)?.value?.initial_stock,
    }))
  }
  const rules = rowsOf('rule')
  const products = rowsOf('product')
  const jobDirty = [...draft.keys()].some(key => key.startsWith('job:'))
  const affected = new Set([...conflicts, ...rejected.map(({ operation }) => settingsAddress(operation))])
  const stale = new Set([...staleRuleAmounts, ...rejected.flatMap(({ code, operation }) => {
    const address = settingsAddress(operation)
    const current = entryOf(address)?.value
    return code === 'STALE_STATE' && operation.type === 'rule.save' && current?.kind === 'manual'
      && operation.payload.amount !== current.amount ? [address] : []
  })])

  function update(key, change) {
    if (!isActive()) return
    setDraft(previous => changeDraft(previous, key, entryOf(key), change))
    setStaleRuleAmounts(previous => {
      if (!previous.has(key)) return previous
      const next = new Set(previous)
      next.delete(key)
      return next
    })
    setNotice('')
  }

  async function save() {
    if (writing.current || !isActive()) return
    if (draft.has('class')) {
      const schoolYear = valueOf('class').school_year
      if (!schoolYear?.trim()) return setNotice('請輸入學年度')
      try {
        requireText(schoolYear, 'school_year', 1, 20)
      } catch {
        return setNotice('學年度須為 1 到 20 字')
      }
    }
    if (invalidPeriods.size) return setNotice('請輸入有效日期。')
    const plan = draftOperations(draft, scope.classId)
    if (plan.problem) return setNotice(plan.problem)
    if (!plan.items.length) {
      setDraft(new Map())
      setNotice('')
      return
    }
    writing.current = true
    setBusy(true)
    setNotice('')
    setConflicts(new Set())
    setStaleRuleAmounts(new Set())
    try {
      const result = await writeSettings(db, scope, plan, isActive)
      if (!isActive()) return
      if (result.kind === 'created') {
        setSubmission(previous => [
          ...previous.filter(id => !rejected.some(record => record.operation.op_id === id)),
          ...result.operations.map(operation => operation.op_id),
        ])
        setDraft(new Map())
        await refresh()
        if (!isActive()) return
        appStore.notifyDataChanged()
        getSyncRuntime()?.wake()
      } else if (result.code === 'SETTINGS_STALE' || result.code === 'SETTINGS_ROSTER_STALE') {
        const latest = await refresh()
        if (!latest || !isActive()) return
        const retained = rebaseDraft(draft, latest.predicted)
        const conflicting = new Set([...draft.keys()].filter(key => !retained.has(key)))
        if (result.code === 'SETTINGS_ROSTER_STALE') {
          for (const [key, { value, base }] of retained) {
            if (!key.startsWith('job:')) continue
            const ids = value.assignee_ids.filter(id => base.value?.assignee_ids.includes(id)
              || (value.id !== latest.predicted.dutyId && canAssign(latest.predicted.students.get(id))))
            if (ids.length !== value.assignee_ids.length) {
              retained.set(key, { base, value: { ...value, assignee_ids: ids } })
              conflicting.add(key)
            }
          }
        }
        const remoteAmounts = [...conflicting].filter(key => {
          const before = draft.get(key)?.base.value
          const current = latest.predicted.byAddress.get(key)?.value
          return key.startsWith('rule:') && before?.kind === 'manual' && current && before.amount !== current.amount
        })
        setDraft(retained)
        setConflicts(conflicting)
        setStaleRuleAmounts(new Set(remoteAmounts))
        setNotice(conflictMessage)
        getSyncRuntime()?.requestRead(scope)
      } else if (result.code === 'SETTINGS_STOCK_PENDING') {
        await refresh()
        if (isActive()) setNotice('庫存有待送的異動，請等資料更新再儲存')
      } else if (result.code === 'CLASS_NOT_CREATED') {
        await refresh()
      } else setNotice('這項設定沒有存到這台裝置，請再試一次')
    } catch {
      if (isActive()) setNotice('這項設定沒有存到這台裝置，請再試一次')
    } finally {
      writing.current = false
      if (isActive()) setBusy(false)
    }
  }

  async function exportJobs(event) {
    const host = event.currentTarget.closest('.ppt-settings')
    if (jobDirty || data.pendingJobs) return setNotice(jobDirty ? '請先儲存職務設定' : '職務設定待送')
    try {
      const current = await readSettings(db, scope)
      if (!current || !isActive()) return
      if (current.pendingJobs) return setNotice('職務設定待送')
      const info = current.confirmed.byAddress.get('class')?.value
      await exportConfirmedJobs(current.confirmed, info?.alias || info?.name || '班級', host)
    } catch (error) {
      if (isActive()) setNotice(spreadsheetErrorMessage(error, '無法匯出職務表'))
    }
  }

  function openPayroll(returnFocus) {
    if (jobDirty || data.pendingJobs) return setNotice(jobDirty ? '請先儲存職務設定' : '職務設定待送')
    const id = openDialog({
      title: '發放薪資', size: 'S', returnFocus,
      content: <ConnectedPayroll db={db} scope={scope} initial={data} close={() => closeDialog(id)}
        isActive={() => isActive() && dialogStack.getStack().some(entry => entry.id === id)} />,
    })
  }

  return <VillageSettings pin={pin} initialTab={initialTab} destination={destination}
    canSave={draft.size > 0 || invalidPeriods.size > 0}
    backup={<ClassBackup db={db} scope={scope} metadata={data?.backup} isActive={isActive} readFailed={readFailed} />}
    clearSection={<ClearLocalClassSection db={db} scope={scope} />} panels={snapshot && {
    general: {
      info: valueOf('class'), taskTypes: valueOf('taskTypes'), subjects: valueOf('subjects'), periods: valueOf('semesterPeriods'), classId: scope.classId, affected,
      schoolClass: valueOf(schoolCommentClassKey), schoolClassLocked: entryOf(schoolCommentClassKey)?.incomplete,
      onSchoolClass: value => update(schoolCommentClassKey, () => value),
      onInfo: value => update('class', () => value), onTypes: value => update('taskTypes', () => value),
      onSubjects: value => update('subjects', () => value),
      onPeriods: value => update('semesterPeriods', () => value), entryPage, onEntry: updateEntry, entryFailed, classField, originalText,
      onPeriodInvalid: (field, invalid) => setInvalidPeriods(previous => {
        const next = new Set(previous)
        if (invalid) next.add(field)
        else next.delete(field)
        return next
      }),
    },
    jobs: {
      jobs, affected, students: snapshot.students, dutyId: valueOf(jobAddress(snapshot.dutyId))?.disabled ? null : snapshot.dutyId,
      setJob: (id, patch) => update(jobAddress(id), job => ({ ...job, id, ...patch })),
      setAssignments: changes => setDraft(previous => {
        let next = previous
        for (const [id, assignee_ids] of changes) {
          const address = jobAddress(id)
          next = changeDraft(next, address, snapshot.byAddress.get(address), job => ({ ...job, assignee_ids }))
        }
        return next
      }),
      onExport: exportJobs, onPayroll: openPayroll,
    },
    rules: {
      categories: valueOf('ruleCategories'), categoriesLocked: entryOf('ruleCategories')?.incomplete,
      rules: rules.filter(rule => rule.kind === 'manual'), affected, stale,
      setCategories: value => update('ruleCategories', () => value),
      setRule: (id, patch) => update(ruleAddress(id), value => ({ ...value, ...patch })),
    },
    shop: {
      meta: valueOf('shopMeta'), metaLocked: entryOf('shopMeta')?.incomplete, products, currency: valueOf('currency'),
      affected, pendingStock: data.pendingStock, productId, originalText, setMeta: value => update('shopMeta', () => value),
      setProduct: (id, patch) => update(productAddress(id), value => ({ ...value, ...patch })),
    },
    currency: {
      currency: valueOf('currency'), affected, locked: entryOf('currency')?.incomplete,
      setCurrency: value => update('currency', () => value),
    },
    automation: {
      rules: rules.filter(rule => rule.kind === 'event'), affected, grace: valueOf('correctionOverdueGraceDays'),
      graceLocked: entryOf('correctionOverdueGraceDays')?.incomplete, agent: valueOf('agentLimits'),
      agentLocked: entryOf('agentLimits')?.incomplete, missingAmounts: eventAmounts,
      setMissingAmount: (event, amount) => setEventAmounts(previous => ({ ...previous, [event]: amount })),
      setRule: (id, patch) => update(ruleAddress(id), value => ({ ...value, ...patch })),
      setGrace: value => update('correctionOverdueGraceDays', () => value),
      setAgent: value => update('agentLimits', () => value),
    },
    comments: {
      semester: valueOf('currentSemester') ?? '', inferred: inferSemester(),
      semesterLocked: entryOf('currentSemester')?.incomplete, affected,
      setSemester: value => update('currentSemester', () => value || null),
    },
  }} close={() => dialogStack.closeTree(parent())} save={save} readFailed={readFailed} notCreated={data?.notCreated} writeReason={data?.writeReason}
    busy={busy} pending={data?.pendingSettings}
    notice={notice || (rejected.length > 0 ? '有設定變更沒送成' : '')} />
}
