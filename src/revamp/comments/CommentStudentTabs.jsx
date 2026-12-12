import { useId, useRef, useState } from 'react'
import { assessmentPanels } from './assessment-editor-fields.js'

const tabs = [['comment', '評語'], ...Object.entries(assessmentPanels).map(([key, { label }]) => [key, label])]

export default function CommentStudentTabs({ studentName, beforeChange, comment, renderAssessment, initialPanel = 'comment' }) {
  const id = useId()
  const [selected, setSelected] = useState(initialPanel)
  const tabList = useRef(null)
  const activate = async key => {
    if (key !== selected && await beforeChange()) setSelected(key)
  }
  const keyDown = (event, key, index) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const delta = event.key === 'ArrowRight' ? 1 : -1
      tabList.current.children[(index + delta + tabs.length) % tabs.length].focus()
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (!event.repeat) void activate(key)
    }
  }
  return <>
    <div ref={tabList} role="tablist" aria-label="學生資料分頁" className="ppt-comments__tabs">
      {tabs.map(([key, label], index) => <div key={key} id={id + '-tab-' + key} role="tab" className="ppt-button"
        aria-selected={selected === key} aria-controls={id + '-panel-' + key} tabIndex={selected === key ? 0 : -1}
        onClick={() => void activate(key)} onKeyDown={event => keyDown(event, key, index)}>{label}</div>)}
    </div>
    {tabs.map(([key, label]) => <div key={key} role="tabpanel" id={id + '-panel-' + key} hidden={selected !== key}
      aria-label={label + ' ' + studentName}>
      {key === 'comment' ? comment : selected === key && renderAssessment(key)}
    </div>)}
  </>
}
