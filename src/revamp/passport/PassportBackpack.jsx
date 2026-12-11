import { useLayoutEffect, useRef, useState } from 'react'
import Avatar from '../avatar/Avatar.jsx'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { ENROLLMENT, monthDay, passportAssetBreakdown } from './passport-model.js'
import { undoUseTarget } from './passbook-model.js'

const number = new Intl.NumberFormat('zh-TW')

function itemUseDate(value) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : monthDay(machineDate(formatDeviceDate(date)))
}

export default function PassportBackpack({ model, date, today, locked, offline, onUse, book, passbook, destination, onRestore }) {
  const { student, group, jobs, balance, currency, currencyNames, held, used, done, total } = model
  const [expanded, setExpanded] = useState(false)
  const [usedOpen, setUsedOpen] = useState(false)
  const [lastDestination, setLastDestination] = useState(null)
  const heading = useRef(null)
  const heldList = useRef(null)
  const usedList = useRef(null)
  if (destination !== lastDestination) {
    setLastDestination(destination)
    if (destination) {
      setExpanded(true)
      setUsedOpen(true)
    }
  }
  useLayoutEffect(() => {
    if (!destination) return
    const frame = requestAnimationFrame(() => {
      const row = [...(usedList.current?.children ?? []), ...(heldList.current?.children ?? [])]
        .find(node => node.dataset.itemId === destination.id)
      const target = row?.querySelector('button:not(:disabled)') ?? row ?? (destination.fromHistory ? heading.current : null)
      // 捲動以整列為準（存摺「去背包」要看得到整列），焦點仍給列內的按鈕。
      const scrollTarget = row ?? target
      scrollTarget?.scrollIntoView({ block: 'nearest' })
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [destination])
  const restoreResults = passbook.results.filter(row => row.itemId)
  const progress = (date === today ? '今日' : monthDay(date)) + ' ' + done + '/' + total
  const point = currencyNames?.base?.name || '積分'
  const assetNames = { tier2: currencyNames?.tier2?.name || '貓餅乾', tier1: currencyNames?.tier1?.name || '小魚乾', base: '剩餘' + point }
  const assetIcons = { tier2: currency.tier2Icon, tier1: currency.tier1Icon, base: currency.baseIcon }
  const digits = value => Number.isFinite(value) ? number.format(value) : '—'
  const breakdown = passportAssetBreakdown(balance, currency)

  return (
    <aside className="ppt-passport-side" data-expanded={expanded}>
      <div className="ppt-passport-identity">
        <Avatar value={student.avatar} displaySize={64} preferHighDensity />
        <div>
          <strong>{student.name}</strong>
          <div className="ppt-passport-tags">
            {student.seat_number != null && <span className="ppt-passport-tag ppt-look-tag ppt-look-tag--gray">{student.seat_number} 號</span>}
            <span className="ppt-passport-tag ppt-look-tag ppt-look-tag--sky">{group}</span>
            {ENROLLMENT[student.enrollment_status] && <span className="ppt-passport-tag ppt-look-tag ppt-look-tag--mint">{ENROLLMENT[student.enrollment_status]}</span>}
          </div>
        </div>
      </div>
      <button type="button" className="ppt-button ppt-passport-summary" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <span>{progress}</span><span>{digits(balance)} {point}</span><span>背包 {held.length} <span aria-hidden="true">{expanded ? '▾' : '▸'}</span></span>
      </button>
      <div className="ppt-passport-details">
        <div className="ppt-passport-card ppt-passport-fact"><strong>{date === today ? '今日完成' : monthDay(date) + ' 完成'}</strong>{' '}<b>{done}/{total}</b></div>
        <div className="ppt-passport-card ppt-passport-fact"><strong>職務</strong>{' '}<span>{jobs.length ? jobs.join('、') : '尚未指派職務'}</span></div>
        <section className="ppt-passport-card">
          <h3>資產</h3>
          <div className="ppt-passport-assets">
            <dl className="ppt-passport-assets__total">
              <dt>{point}</dt><dd><b>{digits(balance)}</b></dd>
            </dl>
            {breakdown.length > 0 && <dl className="ppt-passport-assets__breakdown">
              {breakdown.map(([tier, amount]) => <div key={tier}>
                <dt><span aria-hidden="true">{assetIcons[tier]}</span>{assetNames[tier]}</dt><dd>{digits(amount)}</dd>
              </div>)}
            </dl>}
          </div>
        </section>
        <section className="ppt-passport-card">
          <h3 ref={heading} tabIndex={-1}>道具背包（{held.length}）</h3>
          {offline && !locked && <p>離線時不能核銷，連線後再按</p>}
          <div className="ppt-passport-actions ppt-passport-held" ref={heldList}>
            {held.map(item => (
              <button type="button" className="ppt-button ppt-look-btn" key={item.key.item_id} data-item-id={item.key.item_id}
                disabled={locked || offline} onClick={event => onUse(item, event.currentTarget, heading.current)}>
                {item.value.product_icon && <span aria-hidden="true">{item.value.product_icon}</span>}
                {item.value.product_name}
              </button>
            ))}
          </div>
          <div aria-live="polite">
            {restoreResults.length > 0 && (
              <ul className="ppt-passport-results">
                {restoreResults.map(row => (
                  <li key={row.id}>
                    {row.outcome === '已存好' ? '已復原：' + row.itemName :
                      row.outcome === '待送' ? row.itemName + ' · 復原待送' : row.itemName + ' · 沒存成'}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {passbook.failure?.action.itemId && <p role="alert">復原使用 · 沒存成</p>}
          {used.length > 0 && (
            <div className="ppt-passport-used">
              <button type="button" className="ppt-button ppt-look-btn" aria-expanded={usedOpen}
                aria-label={usedOpen ? '收起已使用的道具' : '展開已使用的道具'} onClick={() => setUsedOpen(!usedOpen)}>
                已使用 {used.length} 項 <span aria-hidden="true">{usedOpen ? '▾' : '▸'}</span>
              </button>
              {usedOpen && <ul ref={usedList}>{used.map(item => {
                const date = itemUseDate(item.usedAt)
                const target = undoUseTarget(item, book)
                const pending = target && book.pendingUndo.has(target.op_id)
                return (
                  <li key={item.key.item_id} data-item-id={item.key.item_id} tabIndex={-1}>
                    {item.value.product_name}{date && <small>{date} 使用</small>}
                    {target && <button type="button" className="ppt-button ppt-button--caution" disabled={locked || passbook.writing || pending}
                      onClick={() => onRestore(item)}>復原使用</button>}
                  </li>
                )
              })}</ul>}
            </div>
          )}
        </section>
      </div>
    </aside>
  )
}
