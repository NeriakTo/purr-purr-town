import { useEffect, useMemo, useRef, useState } from 'react'
import { subscribeDataChanged } from '../app/data-access.js'
import Avatar from '../avatar/Avatar.jsx'
import { spreadsheetErrorMessage } from '../export/load-excel.js'
import { digits } from '../passport/passbook-model.js'
import { readWealth } from './wealth-data.js'
import { exportWealth } from './wealth-export.js'
import { PERIOD_LABELS, wealthConversion, wealthModel, wealthRanking } from './wealth-model.js'

const badges = ['', '🥇', '🥈', '🥉', '💫', '⭐']
const monthDay = date => date.slice(5).split('-').map(Number).join('/')

function WealthTable({ rows, period, pointsLabel, currency, listRef }) {
  return (
    <div className="ppt-wealth__list" ref={listRef} tabIndex={0} role="region" aria-label="財富榜名單">
      <table className="ppt-wealth__table">
        <colgroup>
          <col className="ppt-wealth__rank-col" />
          <col />
          {!period && <col className="ppt-wealth__balance-col" />}
          <col className="ppt-wealth__points-col" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">名次</th>
            <th scope="col">村民</th>
            {!period && <th scope="col" className="ppt-wealth__number">餘額</th>}
            <th scope="col" className="ppt-wealth__number">{pointsLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const conversion = wealthConversion(row.totalEarned, currency)
            return (
              <tr key={row.id} data-rank={row.rank} data-top={row.rank <= 3 ? 'three' : row.rank <= 5 ? 'five' : undefined}>
                <td><span className="ppt-wealth__badge">
                  {badges[row.rank] && <span aria-hidden="true">{badges[row.rank]}</span>}
                  {row.rank}
                </span></td>
                <th scope="row">
                  <div className="ppt-wealth__villager">
                    <Avatar value={row.avatar} size={40} />
                    <div>
                      {row.number != null && <small>{row.number}號</small>}
                      <strong>{row.name}</strong>
                    </div>
                  </div>
                </th>
                {!period && <td className="ppt-wealth__number">{digits(row.balance)}</td>}
                <td className="ppt-wealth__number">
                  <strong>{digits(row.totalEarned)}</strong>
                  {conversion && <small>{conversion}</small>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {rows.length === 0 && <p className="ppt-wealth__status">目前沒有村民資料</p>}
    </div>
  )
}

function Board({ model }) {
  const [selected, setSelected] = useState('all')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const list = useRef(null)
  const { periods, students, currency, pointName, className } = model
  const period = periods.find(item => item.key === selected)
  const modes = ['all', ...periods.map(item => item.key)]
  const mode = period?.key ?? 'all'
  const label = PERIOD_LABELS[mode]
  const { rows, total } = useMemo(() => wealthRanking(students, mode), [students, mode])
  const pointsLabel = label + '加分'
  const range = period ? `${monthDay(period.start)} 到 ${monthDay(period.end)}` : '全部期間'

  function select(key) {
    setSelected(key)
    setExportError('')
    if (list.current) list.current.scrollTop = 0
  }

  function handlePeriodKey(event, index) {
    const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
    if (direction) {
      event.preventDefault()
      const next = (index + direction + modes.length) % modes.length
      event.currentTarget.parentElement.children[next].focus()
      select(modes[next])
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      select(modes[index])
    }
  }

  async function download(event) {
    const host = event.currentTarget.parentElement
    setExporting(true)
    setExportError('')
    try {
      await exportWealth(rows, className, period ?? null, host)
    } catch (error) {
      setExportError(spreadsheetErrorMessage(error))
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <p className="ppt-wealth__summary" aria-live="polite">{rows.length} 位村民・{pointsLabel}合計 {digits(total)} {pointName}</p>
      <div className="ppt-wealth__top">
        {periods.length > 0 && (
          <div className="ppt-wealth__periods" role="radiogroup" aria-label="期間">
            {modes.map((key, index) => (
              <span className="ppt-button" key={key} role="radio" aria-checked={mode === key}
                tabIndex={mode === key ? 0 : -1} onClick={() => select(key)} onKeyDown={event => handlePeriodKey(event, index)}>
                {PERIOD_LABELS[key]}
              </span>
            ))}
          </div>
        )}
        <p>{label}：{range}，共 {rows.length} 位</p>
      </div>
      <WealthTable rows={rows} period={period} pointsLabel={pointsLabel} currency={currency} listRef={list} />
      <footer className="ppt-wealth__footer">
        {exportError && <p role="alert">{exportError}</p>}
        <button type="button" className="ppt-button" disabled={exporting || rows.length === 0}
          title={`匯出 Excel，檔名帶班名與${period ? label + '日期' : '「累計」'}`} onClick={download}>匯出</button>
      </footer>
    </>
  )
}

export default function Wealth({ db, scope }) {
  const [snapshot, setSnapshot] = useState({})

  useEffect(() => {
    let revision = 0
    function refresh() {
      const ticket = ++revision
      readWealth(db, scope).then(
        data => { if (ticket === revision) setSnapshot({ data }) },
        () => { if (ticket === revision) setSnapshot({ failed: true }) },
      )
    }
    const unsubscribe = subscribeDataChanged(refresh)
    refresh()
    return () => {
      revision += 1
      unsubscribe()
    }
  }, [db, scope])

  const model = useMemo(() => snapshot.data && wealthModel(snapshot.data), [snapshot.data])
  const message = snapshot.data === null ? '財富榜資料尚未同步完成。' : '載入中'
  return (
    <div className="ppt-wealth">
      {model ? <Board model={model} /> : (
        <p className="ppt-wealth__status" role={snapshot.failed ? 'alert' : 'status'}>
          {snapshot.failed ? '無法讀取財富榜，請重新開啟。' : message}
        </p>
      )}
    </div>
  )
}
