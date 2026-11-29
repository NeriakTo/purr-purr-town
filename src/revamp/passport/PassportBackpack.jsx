import { useLayoutEffect, useRef, useState } from 'react'
import Avatar from '../avatar/Avatar.jsx'
import { formatDeviceDate, machineDate } from '../map/today.js'
import { ENROLLMENT, monthDay } from './passport-model.js'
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
      const row = [...(usedList.current?.children ?? [])].find(node => node.dataset.itemId === destination.id)
      const target = row?.querySelector('button:not(:disabled)') ?? row
      row?.scrollIntoView({ block: 'nearest' })
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [destination])
  const restoreResults = passbook.results.filter(row => row.itemId)
  const progress = (date === today ? '今日' : monthDay(date)) + ' ' + done + '/' + total
  const point = currencyNames?.base?.name || '積分'
  const fish = currencyNames?.tier1?.name || '小魚乾'
  const cookie = currencyNames?.tier2?.name || '貓餅乾'
  const digits = value => Number.isFinite(value) ? number.format(value) : '—'
  const tier = rate => digits(Number.isFinite(balance) ? Math.floor(balance / rate) : null)

  return (
    <aside className="ppt-passport-side" data-expanded={expanded}>
      <div className="ppt-passport-identity">
        <Avatar value={student.avatar} />
        <div>
          <strong>{student.name}</strong>
          <div className="ppt-passport-tags">
            {student.seat_number != null && <span className="ppt-passport-tag">{student.seat_number} 號</span>}
            <span className="ppt-passport-tag">{group}</span>
            {ENROLLMENT[student.enrollment_status] && <span className="ppt-passport-tag">{ENROLLMENT[student.enrollment_status]}</span>}
          </div>
        </div>
      </div>
      <button type="button" className="ppt-button ppt-passport-summary" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <span>{progress}</span><span>{point} {digits(balance)}</span><span>背包 {held.length} <span aria-hidden="true">{expanded ? '▾' : '▸'}</span></span>
      </button>
      <div className="ppt-passport-details">
        <div className="ppt-passport-card"><strong>{date === today ? '今日完成' : monthDay(date) + ' 完成'}</strong> {done}/{total}</div>
        <div className="ppt-passport-card"><strong>職務</strong> {jobs.length ? jobs.join('、') : '尚未指派職務'}</div>
        <section className="ppt-passport-card">
          <h3>資產</h3>
          <dl className="ppt-passport-assets">
            <dt>{point}</dt><dd>{digits(balance)}</dd>
            <dt>{fish}</dt><dd>{tier(currency.tier1Rate)}</dd>
            <dt>{cookie}</dt><dd>{tier(currency.tier2Rate)}</dd>
          </dl>
        </section>
        <section className="ppt-passport-card">
          <h3 ref={heading} tabIndex={-1}>道具背包（{held.length}）</h3>
          {offline && !locked && <p>離線時不能核銷，連線後再按</p>}
          <div className="ppt-passport-actions">
            {held.map(item => (
              <button type="button" className="ppt-button" key={item.key.item_id} data-item-id={item.key.item_id}
                disabled={locked || offline} onClick={event => onUse(item, event.currentTarget, heading.current)}>
                {item.value.product_icon && <span aria-hidden="true">{item.value.product_icon}</span>}
                {item.value.product_name}
              </button>
            ))}
          </div>
          <div aria-live="polite">
            {restoreResults.length > 0 && (
              <ul className="ppt-passport-results">
                {restoreResults.map(row => {
                  const canReturn = book.groups.some(group => group.item?.key.item_id === row.itemId && group.returnTarget)
                  return (
                    <li key={row.id}>
                      {row.outcome === '已存好' ? '已復原：' + row.itemName :
                        row.outcome === '待送' ? row.itemName + ' · 復原待送' : row.itemName + ' · 沒存成'}
                      {row.outcome === '已存好' && canReturn && <small>回到背包，購買那一筆可以退貨</small>}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          {passbook.failure?.action.itemId && <p role="alert">復原使用 · 沒存成</p>}
          {used.length > 0 && (
            <div className="ppt-passport-used">
              <button type="button" className="ppt-button" aria-expanded={usedOpen}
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
