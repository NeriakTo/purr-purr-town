import { useState } from 'react'
import { RULE_EVENTS } from '../ops/rules.definitions.js'
import { SettingsHistoryOriginal } from './settings-history-destination.jsx'
import { useSettingsHistoryDestination } from './settings-history-destination.js'

const limits = {
  max_students_per_call: '每次最多人數',
  max_students_per_10min: '10 分鐘人數上限',
  max_points_per_tx: '單筆點數上限',
  max_points_per_student_per_day: '每人每日上限',
  max_pending_held: '等待老師確認的批次上限',
}

function EventRule({ eventKey, label, rules, disabled, affected, missingAmount, setMissingAmount, setRule, destination }) {
  const [selected, setSelected] = useState(() => rules.some(rule => rule.id === destination?.id && rule.disabled) ? destination.id : '')
  const destinationProps = useSettingsHistoryDestination(destination)
  const active = rules.find(rule => !rule.disabled)
  const history = rules.filter(rule => rule.disabled)
  const chosen = history.length === 1 ? history[0] : history.find(rule => rule.id === selected)
  const amount = active?.amount ?? chosen?.amount ?? missingAmount ?? ''
  const locked = disabled || Boolean(active?.incomplete) || Boolean(chosen?.incomplete && !active)
  function toggle() {
    if (active) return setRule(active.id, { disabled: true })
    if (chosen) return setRule(chosen.id, { disabled: false })
    setRule(crypto.randomUUID(), { kind: 'event', event: eventKey, name: label, amount, disabled: false })
    setMissingAmount('')
  }
  return <div className="ppt-settings__event" data-rule-event={eventKey}
    data-affected={rules.some(rule => affected.has('rule:' + rule.id)) || undefined} {...destinationProps}>
    <span>{label}</span>
    <label>金額<input type="number" aria-label={label + '金額'} value={amount}
      data-history-field={destination && active?.id === destination.id ? 'event' : undefined}
      disabled={locked || (!active && history.length > 0)}
      onChange={event => active ? setRule(active.id, { amount: event.target.value }) : setMissingAmount(event.target.value)} /></label>
    <button type="button" className="ppt-button" disabled={locked || (!active && (history.length > 0 ? !chosen : amount === ''))}
      data-history-field={destination && !active && history.length === 1 && chosen?.id === destination.id ? 'event' : undefined}
      onClick={toggle}>{active ? '停用' : history.length ? '重新啟用' : '啟用'}</button>
    {!active && !history.length && <p>尚未啟用</p>}
    {!active && history.length > 1 && <label className="ppt-settings__row-message">選擇要重新啟用的規則
      <select value={selected} disabled={disabled} data-history-field={destination ? 'event' : undefined}
        onChange={event => setSelected(event.target.value)}>
        <option value="" hidden />
        {history.map(rule => <option key={rule.id} value={rule.id}>{rule.name} · {rule.amount}</option>)}
      </select>
    </label>}
    <SettingsHistoryOriginal destination={destination} row />
  </div>
}

export function AutomationSettings({ rules, disabled, affected, grace, agent, graceLocked, agentLocked,
  missingAmounts, setMissingAmount, setRule, setGrace, setAgent, destination }) {
  const graceDestination = destination?.key === 'correctionOverdueGraceDays' ? destination : undefined
  const destinationProps = useSettingsHistoryDestination(graceDestination)
  return <div className="ppt-settings__v26">
    <section className="ppt-settings__section">
      <h3>事件規則</h3>
      {Object.entries(RULE_EVENTS).map(([event, label]) => <EventRule key={event} eventKey={event} label={label}
        rules={rules.filter(rule => rule.event === event)} disabled={disabled} affected={affected}
        destination={destination?.event === event ? destination : undefined}
        missingAmount={missingAmounts[event]} setMissingAmount={amount => setMissingAmount(event, amount)} setRule={setRule} />)}
    </section>
    <section className="ppt-settings__section" data-affected={affected.has('correctionOverdueGraceDays') || undefined}
      {...destinationProps}>
      <h3>訂正逾期</h3>
      <SettingsHistoryOriginal destination={graceDestination} />
      <div className="ppt-settings__fields">
        <label>逾期寬限天數<input type="number" value={grace} disabled={disabled || graceLocked}
          data-history-field={graceDestination ? 'grace' : undefined}
          onChange={event => setGrace(event.target.value)} /></label>
      </div>
    </section>
    <section className="ppt-settings__section" data-affected={affected.has('agentLimits') || undefined}>
      <h3>語音助手（小野）自動操作上限</h3>
      <div className="ppt-settings__fields">
        {Object.entries(limits).map(([key, label]) => <label key={key}>{label}
          <input type="number" value={agent[key]} disabled={disabled || agentLocked}
            onChange={event => setAgent({ ...agent, [key]: event.target.value })} />
        </label>)}
      </div>
    </section>
  </div>
}
