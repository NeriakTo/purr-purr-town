import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useLayoutEffect, useRef, useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import LineIcon from '../plaza/LineIcon.jsx'
import { amountInput, digits, passbookPeriod, signed, taipeiDate } from './passbook-model.js'
import { monthDay } from './passport-model.js'

const labels = { all: '全部', midterm: '期中', final: '期末' }
const EMPTY = { amount: '', reason: '' }
const reasonInput = reason => reason.trim() ? { reason: reason.trim() } : {}
const validReason = reason => [...reason.trim()].length <= 100
const stale = '資料已更新，請核對變更。'
const amountTone = amount => amount > 0 ? 'positive' : amount < 0 ? 'negative' : undefined

export function PassportCorrection({ group, submit, close }) {
  const reason = useClassWritePolicy()?.reason
  const { root, effectiveAmount: expect } = group
  const [draft, setDraft] = useState({ amount: String(expect), reason: '' })
  const [status, setStatus] = useState(null)
  const amount = amountInput(draft.amount, true)
  const blocked = Boolean(reason) || status === 'saving' || status === 'changed' || amount === null ||
    !validReason(draft.reason) || (amount === expect && !draft.reason.trim())

  async function save(event) {
    event.preventDefault()
    if (blocked) return
    setStatus('saving')
    const result = await submit({
      type: 'tx.correct', rootId: root.transaction_id, expect, label: '更正',
      input: { new_amount: amount, ...reasonInput(draft.reason) },
    })
    if (result?.kind === 'created') close()
    else setStatus(result?.kind ?? null)
  }

  return (
    <form className="ppt-passbook-correction" onSubmit={save}>
      <dl>
        <dt>原始摘要</dt><dd>{root.reason}</dd>
        <dt>原始金額</dt><dd>{signed(root.amount)}</dd>
        <dt>目前金額</dt><dd>{signed(expect)}</dd>
      </dl>
      <label>修正後金額
        <input disabled={Boolean(reason)} inputMode="text" aria-invalid={draft.amount !== '' && amount === null} value={draft.amount}
          onChange={event => setDraft({ ...draft, amount: event.target.value })} />
      </label>
      <label>修正原因（選填）
        <input disabled={Boolean(reason)} aria-label="修正原因" aria-invalid={!validReason(draft.reason)} value={draft.reason}
          onChange={event => setDraft({ ...draft, reason: event.target.value })} />
      </label>
      <p>差額 {amount === null ? '—' : signed(amount - expect)}</p>
      {reason && <p role="status">{reason}</p>}
      {status && status !== 'saving' && <p role="alert">{status === 'changed' ? stale : '沒存成'}</p>}
      <NestedActions>
        <NestedButton onClick={close}>取消</NestedButton>
        <button type="submit" className="ppt-button ppt-nested-button--primary" disabled={blocked}>更正</button>
      </NestedActions>
    </form>
  )
}

function RuleGroups({ rules, disabled, apply }) {
  const categories = new Map()
  for (const rule of rules) {
    const category = rule.value.category || '其他'
    const categoryRules = categories.get(category) ?? []
    categoryRules.push(rule)
    categories.set(category, categoryRules)
  }
  return (
    <section aria-label="快速操作">
      <h3>快速操作</h3>
      {[...categories].map(([category, rules], index) => (
        <details className="ppt-passbook-rules" key={category} open={index === 0 ? true : undefined}>
          <summary>
            <LineIcon name="chevR" />{category}<span>（加 {rules.filter(rule => rule.value.amount > 0).length}、扣 {rules.filter(rule => rule.value.amount < 0).length}）</span>
          </summary>
          <div className="ppt-passport-actions">
            {rules.map(rule => (
              <button type="button" className="ppt-button ppt-look-btn" key={rule.key.rule_id + ':' + rule.rev} disabled={disabled}
                onClick={event => { if (event.detail <= 1) apply(rule) }}>{rule.value.name}{' '}
                <span data-amount-tone={amountTone(rule.value.amount)}>{signed(rule.value.amount)}</span>
              </button>
            ))}
          </div>
        </details>
      ))}
    </section>
  )
}

function RuleResult({ control, rules, locked, apply }) {
  const [dismissed, setDismissed] = useState(null)
  const latest = control.results.filter(row => row.rule).at(-1)
  const failure = control.failure?.action.rule && control.failure
  const attempted = failure?.action.rule ?? latest?.rule
  if (!attempted) return null
  const fresh = rules.find(row => row.key.rule_id === attempted.key.rule_id)
  const staleReceipt = latest?.attention?.code === 'RULE_VERSION_STALE'
  const expectedRev = latest?.attention?.receipt?.current?.rev
  const versionChanged = failure?.kind === 'changed' || failure?.kind === 'rule_version_changed' || staleReceipt
  const showChange = versionChanged && fresh && fresh.rev !== attempted.rev &&
    (!Number.isInteger(expectedRev) || fresh.rev >= expectedRev)
  const key = failure ?? latest?.id
  if (!key || dismissed === key) return null
  const name = attempted.value.name
  if (showChange) return (
    <div className="ppt-passport-card">
      <div>
        <strong>這條規則剛被改過</strong>
        <p>{name}：{signed(attempted.value.amount)} 改成 {signed(fresh.value.amount)}</p>
        <p>照新的金額記嗎？</p>
      </div>
      <div className="ppt-passport-actions">
        <button type="button" className="ppt-button" onClick={() => { setDismissed(key); control.clearFailure() }}>不記了</button>
        <button type="button" className="ppt-button" key={fresh.rev} disabled={locked}
          onClick={() => { setDismissed(key); apply(fresh) }}>照新的記</button>
      </div>
    </div>
  )
  if (!failure && latest?.outcome === '已存好' && control.dismissedRule !== latest.id) return (
    <div className="ppt-passbook-result">
      <div>
        <p>已記：{name} {signed(attempted.value.amount)}</p>
        {latest.repeatNotice && <p>{latest.repeatNotice}</p>}
      </div>
      <button type="button" className="ppt-button" onClick={() => control.dismissRule(latest.id)}>關掉</button>
    </div>
  )
  return null
}

function TransactionActions({ group, disabled, onCorrect, onTask, onBackpack, submit }) {
  const { root, effectiveAmount, item } = group
  const rootId = root.transaction_id
  const blocked = disabled || group.pending
  return (
    <div className="ppt-passbook-row-actions">
      {group.used && <span>道具已使用，要退請先復原使用</span>}
      <div className="ppt-passport-actions">
        {group.correct && <button type="button" className="ppt-button ppt-look-pill ppt-look-pill--gray" disabled={blocked}
          onClick={event => onCorrect(group, event.currentTarget)}>更正</button>}
        {group.reverse && <button type="button" className="ppt-button ppt-button--caution ppt-look-pill ppt-look-pill--apricot" disabled={blocked}
          onClick={() => submit({ type: 'tx.reverse', rootId, expect: effectiveAmount, label: '退回這筆' })}>退回這筆</button>}
        {group.returnTarget && <button type="button" className="ppt-button ppt-button--caution ppt-look-pill ppt-look-pill--apricot" disabled={blocked}
          onClick={() => submit({ type: 'op.undo', rootId, target: group.returnTarget, label: '退貨' })}>退貨</button>}
        {group.taskId && <button type="button" className="ppt-button ppt-look-pill ppt-look-pill--sky" onClick={() => onTask(group.taskId)}>去改繳交狀態</button>}
        {group.used && <button type="button" className="ppt-button ppt-look-pill ppt-look-pill--sky" onClick={() => onBackpack(item.key.item_id)}>去背包</button>}
      </div>
      {group.reversed ? <span>已退回</span> : !group.correct && !group.reverse && <span>不能更正或退回</span>}
      {group.pending && <span>待送</span>}
    </div>
  )
}

function Ledger({ section, book, periodControls, ...actions }) {
  return (
    <section>
      <div className="ppt-passbook-ledger-head"><h3>交易紀錄</h3>{periodControls}</div>
      {section.count === 0 ? <div className="ppt-passbook-empty">
        <p>尚無交易紀錄</p>
        <p>從上方「快速操作」或「手動調整」記第一筆</p>
      </div> : (
        <div role="table" aria-label="交易紀錄" className="ppt-passbook-table">
          <div role="row" className="ppt-passbook-row ppt-passbook-table-head">
            <span role="columnheader">日期</span><span role="columnheader">摘要</span><span role="columnheader">收支</span>
            <span role="columnheader" className="ppt-passbook-balance">結餘</span>
            <span role="columnheader" className="ppt-passbook-action">處理</span>
          </div>
          {section.groups.map(group => (
            <div role="rowgroup" key={group.root.transaction_id}>
              {group.entries.map((row, index) => {
                const child = index > 0
                return (
                  <div role="row" key={row.transaction_id} tabIndex={child ? undefined : -1} data-transaction-id={row.transaction_id}
                    data-voided={row.voided ? true : undefined}
                    className={'ppt-passbook-row' + (child ? ' ppt-passbook-child' : '')}>
                    <span role="cell">{child ? '' : monthDay(taipeiDate(row.effective_at ?? row.occurred_at))}</span>
                    <span role="cell" className="ppt-passbook-description">
                      {child && <span aria-hidden="true">↳ </span>}
                      {child ? book.childSummaries.get(row.transaction_id) : row.reason}
                      {row.voided && <del>（已作廢）</del>}
                      {!child && group.entries.some(entry => entry.kind === 'correction') && <small className="ppt-look-tag ppt-look-tag--gray">已更正</small>}
                    </span>
                    <span role="cell" className="ppt-passbook-amount" data-amount-tone={amountTone(row.amount)}>{signed(row.amount)}</span>
                    <span role="cell" className="ppt-passbook-balance">{digits(book.balances?.get(row.transaction_id))}</span>
                    {!child && <div role="cell" className="ppt-passbook-action"><TransactionActions group={group} {...actions} /></div>}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export default function PassportPassbook({ book, control, locked, destination, onCorrect, onTask, onBackpack, conflictButtons }) {
  const [period, setPeriod] = useState('all')
  const [draft, setDraft] = useState(EMPTY)
  const [lastDestination, setLastDestination] = useState(null)
  const main = useRef(null)
  const amountField = useRef(null)
  const scopedPeriod = book.periods.some(row => row.key === period) ? period : 'all'
  const section = passbookPeriod(book, scopedPeriod)
  const disabled = locked || control.writing
  const amount = amountInput(draft.amount)

  if (destination !== lastDestination) {
    setLastDestination(destination)
    if (destination?.kind === 'transaction') setPeriod('all')
    if (destination?.kind === 'manual') setDraft({ amount: destination.amount ?? '', reason: destination.reason ?? '' })
  }

  useLayoutEffect(() => {
    if (!destination) return
    const frame = requestAnimationFrame(() => {
      if (destination.kind === 'manual') amountField.current?.focus()
      if (destination.kind !== 'transaction') return
      const element = [...(main.current?.querySelectorAll('[data-transaction-id]') ?? [])]
        .find(node => node.dataset.transactionId === destination.id)
      element?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [destination])

  async function manual(event) {
    event.preventDefault()
    if (disabled || amount === null || !validReason(draft.reason)) return
    const result = await control.submit({ type: 'points.adjust', label: '手動調整', input: { amount, ...reasonInput(draft.reason) } })
    if (result?.kind === 'created') setDraft(current => current === draft ? EMPTY : current)
  }

  function apply(rule) {
    void control.submit({ type: 'points.apply_rule', label: rule.value.name, rule })
  }

  return (
    <div className="ppt-passbook" ref={main}>
      <div>
        <RuleGroups rules={book.rules} disabled={disabled} apply={apply} />
        <div className="ppt-passbook-rule-notice" aria-live="polite">
          <RuleResult control={control} locked={disabled} rules={book.rules} apply={apply} />
        </div>
      </div>
      {control.failure && !control.failure.action.itemId && <p role="alert">{control.failure.kind === 'changed' ? stale : '沒存成'}</p>}
      {conflictButtons}
      <section>
        <h3>手動調整</h3>
        <form className="ppt-passbook-manual" onSubmit={manual}>
          <label>金額（正負）
            <input ref={amountField} aria-label="金額" inputMode="text" disabled={disabled}
              aria-invalid={draft.amount !== '' && amount === null}
              value={draft.amount} onChange={event => setDraft({ ...draft, amount: event.target.value })} />
          </label>
          <label>原因
            <input disabled={disabled} aria-invalid={!validReason(draft.reason)}
              value={draft.reason} onChange={event => setDraft({ ...draft, reason: event.target.value })} />
          </label>
          <button type="submit" className="ppt-button ppt-nested-button--primary ppt-look-btn ppt-look-btn--primary"
            disabled={disabled || amount === null || !validReason(draft.reason)}>送出</button>
        </form>
      </section>
      <Ledger section={section} book={book} disabled={disabled} submit={control.submit}
        onCorrect={onCorrect} onTask={onTask} onBackpack={onBackpack} periodControls={book.periods.length > 0 && (
        <div className="ppt-passbook-period">
          <span>期間</span>
          <div className="ppt-passport-actions ppt-look-seg">
            {['all', ...book.periods.map(row => row.key)].map(key => (
              <button type="button" className="ppt-button ppt-look-seg__item" key={key} aria-pressed={scopedPeriod === key}
                onClick={() => setPeriod(key)}>{labels[key]}</button>
            ))}
          </div>
          <span role="status">{scopedPeriod === 'all' ? '全部期間，共 ' + section.count + ' 筆' :
            labels[scopedPeriod] + '區間淨加減分 ' + signed(section.net)}</span>
        </div>
      )} />
    </div>
  )
}
