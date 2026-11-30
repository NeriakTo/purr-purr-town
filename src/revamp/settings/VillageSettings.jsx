import { useId, useRef, useState } from 'react'
import { GeneralSettings } from './GeneralSettings.jsx'
import { JobSettings } from './JobSettings.jsx'
import './settings.css'

// 後續工作包只需在原順序加入各自的內容元件。
const tabOrder = ['general', 'jobs', 'rules', 'shop', 'currency', 'automation', 'sync', 'comments']
const available = {
  general: { label: '一般設定', Panel: GeneralSettings },
  jobs: { label: '職務設定', Panel: JobSettings },
}
const visibleTabs = tabOrder.filter(id => Object.hasOwn(available, id))

export function VillageSettings({ general, jobs, close, save, notice, pending, readFailed, notCreated, canSave, pin }) {
  const [selected, setSelected] = useState('general')
  const [overflow, setOverflow] = useState({ before: false, after: false })
  const tablist = useRef(null)
  const prefix = useId()

  function measure(element) {
    const before = element.scrollLeft > 1
    const after = element.scrollLeft + element.clientWidth + 1 < element.scrollWidth
    setOverflow(previous => previous.before === before && previous.after === after ? previous : { before, after })
  }

  function track(element) {
    tablist.current = element
    if (!element) return
    const observer = new ResizeObserver(() => measure(element))
    observer.observe(element)
    return () => observer.disconnect()
  }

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
    onClick={() => tablist.current?.scrollBy({ left: direction * 120 })} aria-label={label}>{direction > 0 ? '›' : '‹'}</button>
  const { Panel } = available[selected]
  const disabled = Boolean(notCreated || readFailed)
  return <div className="ppt-settings">
    <div className="ppt-settings__tabbar">
      {overflow.before && controls(-1, '捲到前面的分頁')}
      <div className="ppt-settings__tabs" ref={track} role="tablist" onKeyDown={move}
        onScroll={event => measure(event.currentTarget)}>
        {visibleTabs.map(id => <button type="button" key={id} id={prefix + id} data-setting-tab={id}
          role="tab" aria-selected={selected === id} aria-controls={prefix + 'panel-' + id}
          tabIndex={selected === id ? 0 : -1} className="ppt-button"
          onClick={() => choose(id, false)}>{available[id].label}</button>)}
      </div>
      {overflow.after && controls(1, '捲到後面的分頁')}
    </div>
    {visibleTabs.map(id => <div key={id} className="ppt-settings__scroll" id={prefix + 'panel-' + id} role="tabpanel"
      aria-labelledby={prefix + id} hidden={selected !== id}>
      {selected === id && <>
        {readFailed && <p role="alert">無法讀取村莊設定，請再試一次</p>}
        {notCreated && <p role="alert">這個班沒有建成，不能再記</p>}
        {!general && !readFailed && <p role="status">載入中</p>}
        {general && <Panel {...(id === 'general' ? { ...general, pin } : jobs)} disabled={disabled} />}
        {!general && id === 'general' && pin}
      </>}
    </div>)}
    <footer className="ppt-settings__footer">
      <div className="ppt-settings__messages">
        {notice && <p role="alert">{notice}</p>}
        {pending && <p role="status">待送</p>}
      </div>
      <button type="button" className="ppt-button" onClick={close}>取消</button>
      <button type="button" className="ppt-button ppt-settings__primary" onClick={save} disabled={disabled || !canSave}>儲存設定</button>
    </footer>
  </div>
}
