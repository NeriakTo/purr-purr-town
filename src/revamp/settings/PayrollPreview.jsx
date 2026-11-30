import { useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { JOB_CYCLES } from '../ops/job.definitions.js'
import { villagerLabel } from './JobAssignees.jsx'
import { buildPayrollPreview, periodLabel } from './payroll-preview.js'

const reasons = {
  duty_job: '值日職務',
  legacy_period: '跨切換日',
  already_paid: '已發過',
}

function PaidPeople({ people }) {
  return people.map(({ student, paid_on }) => <span key={student.id}>
    {villagerLabel(student)} · {paid_on} 發過
  </span>)
}

export function PayrollPreview({ source, today, close, submit, pending, receipt, problem }) {
  const [cycles, setCycles] = useState(() => new Set(Object.keys(JOB_CYCLES)))
  const [includeLegacy, setIncludeLegacy] = useState(false)
  const [excluded, setExcluded] = useState(() => new Set())
  const preview = buildPayrollPreview({ ...source, today, cycles, includeLegacy, excluded })
  const blocked = pending || Boolean(receipt)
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
      <p className="ppt-settings__pair"><strong>發薪日</strong><strong>{today}（今天）</strong></p>
      <h3>週期</h3>
      <div className="ppt-settings__actions">
        {Object.entries(JOB_CYCLES).map(([key, label]) => <button type="button" className="ppt-button" key={key}
          aria-pressed={cycles.has(key)} disabled={blocked} onClick={() => toggle(cycles, key, setCycles)}>{label}</button>)}
      </div>
      <h3>發放預覽</h3>
      {!preview.ready && <p role="alert">無法取得發薪資料，請連線後再試</p>}
      {preview.ready && !candidates.length && !skipped.length && <p>選中的週期沒有已指派村民的職務</p>}
      {preview.ready && !candidates.length && skipped.length > 0 && <p>沒有可發放的薪資</p>}
      {candidates.map(row => <section key={row.id} className="ppt-settings__pay-row">
        <label className="ppt-settings__check">
          <input type="checkbox" checked={!excluded.has(row.id)} disabled={blocked}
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
            <p>從 {row.first_day} 起，早於切換日 {source.cutoverDate}</p>}
          {row.paid.length > 0 && <div className="ppt-settings__people"><PaidPeople people={row.paid} /></div>}
        </section>)}
      </>}
      {(includeLegacy || skipped.some(row => row.reason === 'legacy_period')) && <label className="ppt-settings__check">
        <input type="checkbox" checked={includeLegacy} disabled={blocked} onChange={event => setIncludeLegacy(event.target.checked)} />
        也發跨切換日
      </label>}
      {pending && <p role="status">待送</p>}
      {problem && <p role="alert">{problem}</p>}
      {receipt && <div role="status">
        <p className="ppt-settings__pair"><strong>已發放 {receipt.count} 人</strong><strong>+{receipt.total}</strong></p>
        {receipt.skipped.length > 0 && <section><h3>這次不發的</h3>
          {receipt.skipped.map(({ id, title, reason, period, count }) => <p key={id}>
            {reasons[reason]}：{title}{period && ` · 期別：${periodLabel({ period })}`}{count > 0 && ` · ${count} 人`}
          </p>)}
        </section>}
      </div>}
    </div>
    <NestedActions>
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={blocked || !preview.ready || !preview.payable.length}
        onClick={() => submit({ cycles, includeLegacy, excluded, today, preview })}>確認發放</NestedButton>
    </NestedActions>
  </div>
}
