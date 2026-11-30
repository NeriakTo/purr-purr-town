import { useState } from 'react'
import { Cat } from 'lucide-react'
import { customSeconds, formatCountdown, PRESET_MINUTES } from './clock.js'

export default function FocusClock({ clock }) {
  const [minutes, setMinutes] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const { running, remaining, duration } = clock
  const status = running ? '專注中...' : remaining ? '暫停中' : null
  const progress = Math.min(1, remaining / duration)

  return (
    <div className="ppt-gadgets__controls">
      <div className="ppt-gadgets__ring" style={{ '--ppt-gadgets-progress': `${progress * 360}deg` }}>
        <div className="ppt-gadgets__face">
          {running && <Cat className="ppt-gadgets__clock-cat" size={28} aria-hidden="true" />}
          <span className="ppt-gadgets__time">{formatCountdown(remaining)}</span>
          <span className="ppt-gadgets__clock-status">{status}</span>
        </div>
      </div>
      <div className="ppt-gadgets__presets">
        {PRESET_MINUTES.map(minute => (
          <button key={minute} type="button" className="ppt-button" title={`設成 ${minute} 分鐘並開始`} onClick={() => clock.preset(minute * 60)}>
            {minute} 分鐘
          </button>
        ))}
      </div>
      <div className="ppt-gadgets__custom">
        <span>自訂</span>
        <label>
          <input type="number" min="0" max="99" aria-label="分" value={minutes} onFocus={selectValue} onChange={event => setMinutes(event.target.value)} />
          <span aria-hidden="true">分</span>
        </label>
        <label>
          <input type="number" min="0" max="59" aria-label="秒" value={seconds} onFocus={selectValue} onChange={event => setSeconds(event.target.value)} />
          <span aria-hidden="true">秒</span>
        </label>
        <button type="button" className="ppt-button" onClick={() => clock.setTime(customSeconds(minutes, seconds))}>設定</button>
      </div>
      <div className="ppt-gadgets__actions">
        <button type="button" className="ppt-button ppt-button--primary" onClick={clock.toggle}>{running ? '暫停' : '開始'}</button>
        <button type="button" className="ppt-button" onClick={clock.reset}>重設</button>
      </div>
    </div>
  )
}

function selectValue(event) {
  event.currentTarget.select()
}
