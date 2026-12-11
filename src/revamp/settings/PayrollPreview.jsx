import { useEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { useAppState } from '../app/use-app.js'
import { taipeiDate } from '../passport/passbook-model.js'
import { readSettings, settingsJobs } from './settings-data.js'
import { payrollSource, writePayroll } from './settings-write.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { JOB_CYCLES } from '../ops/job.definitions.js'
import { shownDate } from '../ui/date-text.js'
import { buildPayrollPreview, periodLabel, villagerLabel } from './payroll-preview.js'

const reasons = {
  duty_job: '值日職務',
  legacy_period: '跨切換日',
  already_paid: '已發過',
}

function PaidPeople({ people }) {
  return people.map(({ student, paid_on }) => <span key={student.id}>
    {villagerLabel(student)} · {shownDate(paid_on)} 發過
  </span>)
}

function PayrollReceipt({ receipt, today, close }) {
  return <div className="ppt-settings-child ppt-settings-pay">
    <div className="ppt-settings__scroll">
      <p className="ppt-settings__pair"><strong>發薪日</strong><strong>{shownDate(receipt.date)}{receipt.date === today && '（今天）'}</strong></p>
      <div role="status">
        <p className="ppt-settings__pair"><strong>已發放 {receipt.count} 人</strong><strong>+{receipt.total}</strong></p>
        {receipt.paid.map(({ id, title, period, first_day, people, amount }) => <section className="ppt-settings__pay-row" key={id}>
          <p className="ppt-settings__pair"><strong>{title}</strong><strong>+{amount}</strong></p>
          <p>期別：{periodLabel({ period, first_day })}</p>
          <p>{people.join('、')}</p>
        </section>)}
        {receipt.skipped.length > 0 && <section><h3>這次不發的</h3>
          {receipt.skipped.map(({ id, title, reason, period, first_day, count }) => <p key={id}>
            {reasons[reason]}：{title}{period && ` · 期別：${periodLabel({ period, first_day })}`}{count > 0 && ` · ${count} 人`}
          </p>)}
        </section>}
      </div>
    </div>
    <NestedActions><NestedButton onClick={close}>關閉</NestedButton></NestedActions>
  </div>
}

export function PayrollPreview({ source, today, operation, close, submit, pending, problem, unavailable }) {
  const [cycles, setCycles] = useState(() => new Set(Object.keys(JOB_CYCLES)))
  const [includeLegacy, setIncludeLegacy] = useState(false)
  const [excluded, setExcluded] = useState(() => new Set())
  const payload = operation?.payload
  const payDate = payload?.pay_date ?? today
  const checkedLegacy = payload?.include_legacy_periods ?? includeLegacy
  const checkedCycles = payload ? new Set(source.jobs.filter(job => payload.job_ids.includes(job.id)).map(job => job.cycle)) : cycles
  const omitted = payload ? new Set(source.jobs.filter(job => !payload.job_ids.includes(job.id)).map(job => job.id)) : excluded
  const preview = buildPayrollPreview({ ...source, today: payDate, cycles: checkedCycles, includeLegacy: checkedLegacy, excluded: omitted })
  const blocked = pending || unavailable
  const skipped = preview.skipped ?? []
  const candidates = preview.candidates ?? []

  function toggle(set, key, update) {
    const next = new Set(set)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    update(next)
  }

  return <div className="ppt-settings-child ppt-settings-pay">
    <div className="ppt-settings__scroll">
      <p className="ppt-settings__pair"><strong>發薪日</strong><strong>{shownDate(payDate)}{payDate === today && '（今天）'}</strong></p>
      <h3>週期</h3>
      <div className="ppt-settings__actions">
        {Object.entries(JOB_CYCLES).map(([key, label]) => <button type="button" className="ppt-button" key={key}
          aria-pressed={checkedCycles.has(key)} disabled={blocked} onClick={() => toggle(cycles, key, setCycles)}>{label}</button>)}
      </div>
      <h3>發放預覽</h3>
      {!preview.ready && <p role="alert">無法取得發薪資料，請連線後再試</p>}
      {preview.ready && !candidates.length && !skipped.length && <p>選中的週期沒有已指派村民的職務</p>}
      {preview.ready && !candidates.length && skipped.length > 0 && <p>沒有可發放的薪資</p>}
      {candidates.map(row => <section key={row.id} className="ppt-settings__pay-row">
        <label className="ppt-settings__check">
          <input type="checkbox" checked={!omitted.has(row.id)} disabled={blocked}
            onChange={() => toggle(excluded, row.id, setExcluded)} />
          <strong>{row.title}</strong>
          <span className="ppt-settings__amount">+{row.amount}</span>
        </label>
        <p>期別：{periodLabel(row)}</p>
        <div className="ppt-settings__people"><b>這次發</b><span>{row.unpaid.map(villagerLabel).join('、')}</span></div>
        {row.paid.length > 0 && <div className="ppt-settings__people"><b>已發過</b><PaidPeople people={row.paid} /></div>}
      </section>)}
      {preview.ready && <p className="ppt-settings__pair"><strong>總計 {preview.count} 人</strong><strong>+{preview.total}</strong></p>}
      {skipped.length > 0 && <>
        <h3>這次不發的</h3>
        {skipped.map(row => <section key={row.id} className="ppt-settings__pay-row">
          <p className="ppt-settings__pair">
            <strong>{reasons[row.reason]}：{row.title}</strong>
            <span>{row.reason === 'duty_job' ? '不由這裡發' : `${row.reason === 'already_paid' ? row.paid.length : row.unpaid.length} 人`}</span>
          </p>
          <p>期別：{periodLabel(row)}</p>
          {row.reason === 'duty_job' && <p>從布告欄發</p>}
          {row.reason === 'legacy_period' && row.first_day && source.cutoverDate &&
            <p>從 {shownDate(row.first_day)} 起，早於切換日 {shownDate(source.cutoverDate)}</p>}
          {row.paid.length > 0 && <div className="ppt-settings__people"><PaidPeople people={row.paid} /></div>}
        </section>)}
      </>}
      {(checkedLegacy || skipped.some(row => row.reason === 'legacy_period')) && <label className="ppt-settings__check">
        <input type="checkbox" checked={checkedLegacy} disabled={blocked} onChange={event => setIncludeLegacy(event.target.checked)} />
        也發跨切換日
      </label>}
      {pending && <p role="status">待送</p>}
      {problem && <p role="alert">{problem}</p>}
    </div>
    <NestedActions>
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={blocked || !preview.ready || !preview.payable.length}
        onClick={() => submit({ cycles, includeLegacy, excluded, today, preview })}>確認發放</NestedButton>
    </NestedActions>
  </div>
}

export function ConnectedPayroll({ db, scope, initial, close, isActive }) {
  const { dataVersion } = useAppState()
  const [data, setData] = useState(initial)
  const [today, setToday] = useState(() => taipeiDate(Date.now()))
  const [receipt, setReceipt] = useState()
  const [problem, setProblem] = useState('')
  const [writing, setWriting] = useState(false)
  const [selectedOperation, setSelectedOperation] = useState(() => initial.operations.find(operation => operation.type === 'payroll.run'))
  const attempted = useRef(selectedOperation)
  const saving = useRef(false)
  const source = payrollSource(data)
  const pendingOperation = data.operations.find(operation => operation.type === 'payroll.run')
  const pending = writing || Boolean(pendingOperation || (selectedOperation && !receipt &&
    !data.rejected.some(record => record.operation.op_id === selectedOperation.op_id)))
  const rejection = selectedOperation && data.rejected.some(record => record.operation.op_id === selectedOperation.op_id)

  useEffect(() => {
    getSyncRuntime()?.requestRead(scope)
  }, [scope, today])

  useEffect(() => {
    if (rejection) getSyncRuntime()?.requestRead(scope)
  }, [rejection, scope])

  useEffect(() => {
    const timer = setInterval(() => {
      const date = taipeiDate(Date.now())
      if (date === today) return
      setProblem('發薪資料有更新，請重新預覽')
      setToday(date)
    }, 1000)
    return () => clearInterval(timer)
  }, [today])

  useEffect(() => {
    let mounted = true
    readSettings(db, scope).then(next => {
      if (mounted && isActive() && next) setData(next)
    }).catch(() => {
      if (mounted && isActive()) setProblem('無法取得發薪資料，請連線後再試')
    })
    return () => { mounted = false }
  }, [dataVersion, db, isActive, scope])

  useEffect(() => getSyncRuntime()?.subscribeReceipt(event => {
    if (event.type !== 'payroll.run' || event.accountId !== scope.accountId || event.classId !== scope.classId ||
        event.op_id !== attempted.current?.op_id || !isActive()) return
    const result = event.result
    if (!Array.isArray(result?.paid) || !Array.isArray(result?.skipped)) {
      setProblem('無法取得發薪資料，請連線後再試')
      setSelectedOperation(null)
      return
    }
    const jobs = new Map(settingsJobs(data.confirmed).map(job => [job.id, job.title]))
    const periods = new Map(data.payroll.map(row => [row.job_id, row]))
    const firstDay = ({ job_id, period }) => {
      const current = periods.get(job_id)
      return current?.period === period ? current?.first_day : null
    }
    const paid = new Map()
    for (const row of result.paid) {
      const id = JSON.stringify([row.job_id, row.period])
      const group = paid.get(id) ?? {
        id, title: jobs.get(row.job_id) ?? row.job_id, period: row.period, first_day: firstDay(row), people: [], amount: 0,
      }
      const student = data.confirmed.students.get(row.student_id)
      group.people.push(student ? villagerLabel(student) : row.student_id)
      group.amount += row.amount
      paid.set(id, group)
    }
    const skipped = new Map()
    for (const row of result.skipped) {
      const title = jobs.get(row.job_id) ?? row.job_id
      if (!Object.hasOwn(reasons, row.reason)) continue
      const id = JSON.stringify([row.job_id, row.reason, row.period])
      const count = skipped.get(id)?.count ?? 0
      skipped.set(id, { id, title, reason: row.reason, period: row.period, first_day: firstDay(row), count: count + (row.student_id ? 1 : 0) })
    }
    setReceipt({
      date: attempted.current.payload.pay_date,
      count: new Set(result.paid.map(item => item.student_id)).size,
      total: result.paid.reduce((sum, item) => sum + item.amount, 0),
      paid: [...paid.values()], skipped: [...skipped.values()],
    })
    getSyncRuntime()?.requestRead(scope)
  }), [data, isActive, scope])

  async function submit(selection) {
    if (saving.current || pending || !isActive()) return
    saving.current = true
    setWriting(true)
    setProblem('')
    try {
      const result = await writePayroll(db, scope, selection, isActive)
      if (!isActive()) return
      if (result.kind === 'created') {
        attempted.current = result.operations[0]
        setSelectedOperation(attempted.current)
        appStore.notifyDataChanged()
        getSyncRuntime()?.wake()
      } else if (result.code === 'PAYROLL_STALE' || result.code === 'PAYROLL_JOB_PENDING') {
        setProblem(result.code === 'PAYROLL_STALE' ? '發薪資料有更新，請重新預覽' : '職務設定待送')
        getSyncRuntime()?.requestRead(scope)
        const fresh = await readSettings(db, scope)
        if (fresh && isActive()) setData(fresh)
      } else if (result.kind === 'payroll_pending') {
        const fresh = await readSettings(db, scope)
        if (fresh && isActive()) setData(fresh)
      } else setProblem('發薪沒成功')
    } catch {
      if (isActive()) setProblem('發薪沒成功')
    } finally {
      saving.current = false
      if (isActive()) setWriting(false)
    }
  }

  if (receipt) return <PayrollReceipt receipt={receipt} today={today} close={close} />
  return <PayrollPreview source={source} today={today} operation={pendingOperation ?? (pending ? selectedOperation : null)}
    close={close} submit={submit} pending={pending} problem={data.writeReason || problem || (rejection ? '發薪沒成功' : '')} unavailable={Boolean(data.writeReason) || data.notCreated || data.pendingJobs} />
}
