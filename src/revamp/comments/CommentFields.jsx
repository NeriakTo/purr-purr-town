import { useRef, useState } from 'react'

import { fieldLabels, commentFields } from './comment-model.js'

const tagsBySubject = {
  '一般導師': ['熱心助人', '負責盡職', '活潑外向', '人緣極佳', '沉默寡言', '專注力佳', '容易分心', '作業優良', '需加強整潔', '禮貌周到', '愛惜公物', '樂於分享'],
  '國語文': ['字跡工整', '喜愛閱讀', '朗讀流暢', '語意表達佳', '成語運用豐富', '寫作具創意', '字音字形需加強'],
  '數學': ['邏輯清晰', '計算細心', '理解力強', '解題速度快', '粗心大意', '空間概念佳', '運算需加強'],
  '英語文': ['發音標準', '樂於開口', '單字量豐富', '聽力敏銳', '勇於表達', '需加強拼字'],
  '藝術': ['具備美感', '富有創意', '色彩豐富', '線條大膽', '歌聲優美', '節奏感強', '鑑賞能力佳'],
  '健康與體育': ['體能優異', '協調性佳', '團隊合作', '遵守規則', '反應靈敏', '展現運動家精神'],
  '自然科學': ['觀察入微', '勇於實驗', '喜愛發問', '邏輯推演', '紀錄詳實'],
  '社會': ['關懷環境', '具備國際觀', '尊重多元', '樂於討論', '具備公民素養'],
}
const subjects = Object.keys(tagsBySubject)

export default function CommentFields({ person, drafts, disabled, change, capture, save, lock, errors, canUndo, canRedo, moveHistory, children }) {
  const [subject, setSubject] = useState(subjects[0])
  const [copyFeedback, setCopyFeedback] = useState(null)
  const copyNumber = useRef(0)
  const observation = drafts.observation?.value ?? person.projected.observation ?? ''
  const pending = person.pendingFields
  async function copyComment(value) {
    const attempt = ++copyNumber.current
    let message
    try {
      await navigator.clipboard.writeText(value)
      message = '已複製評語'
    } catch {
      message = '複製失敗，請再試'
    }
    if (attempt === copyNumber.current) setCopyFeedback({ value, message })
  }
  return <div className="ppt-comments__fields">
    {commentFields.map(field => {
      const label = fieldLabels[field]
      const value = drafts[field]?.value ?? person.projected[field] ?? ''
      const locked = field !== 'observation' && Boolean(person.projected[field + '_locked'])
      const status = errors[field] ? '' : drafts[field] ? '編輯中' : pending?.has(field) ? '待送' :
        Object.hasOwn(person.confirmed, field) ? '已儲存' : ''
      const lockButton = field !== 'observation' && <button type="button" className="ppt-button"
        aria-label={(locked ? '解除鎖定' : '鎖定') + label} disabled={disabled}
        onClick={() => void lock(field, !locked)}>{locked ? '解除鎖定' : '鎖定'}</button>
      return <div className="ppt-comments__field" key={field}>
        <div className="ppt-comments__field-head">
          <label htmlFor={'ppt-comment-' + field}>{label}</label>
          {status && <span>{status}</span>}
          {field === 'comment' ? <div className="ppt-comments__comment-controls">
            {value !== '' && <button type="button" className="ppt-button" onClick={() => void copyComment(value)}>複製</button>}
            <button type="button" className="ppt-button" disabled={disabled || locked || !canUndo}
              onClick={() => void moveHistory(-1)}>復原</button>
            <button type="button" className="ppt-button" disabled={disabled || locked || !canRedo}
              onClick={() => void moveHistory(1)}>重做</button>
            {lockButton}
          </div> : lockButton}
        </div>
        <textarea id={'ppt-comment-' + field} rows={field === 'motto' ? 1 : 3} disabled={disabled || locked}
          value={value}
          onFocus={() => capture(field)} onChange={event => change(field, event.target.value)}
          onBlur={() => void save(field)} />
        {errors[field] && <div role="alert">{errors[field]}</div>}
        {field === 'comment' && <div role="status" className="ppt-comments__copy-feedback">
          {value !== '' && copyFeedback?.value === value ? copyFeedback.message : null}
        </div>}
        {field === 'observation' && <div className="ppt-comments__tags">
          <label>科目<select value={subject} onChange={event => setSubject(event.target.value)}>
            {subjects.map(option => <option key={option}>{option}</option>)}
          </select></label>
          <div className="ppt-comments__chips">
            {tagsBySubject[subject].map(tag => <button className="ppt-button" type="button" key={tag} disabled={disabled}
              onClick={() => change(field, observation.trim() ? observation + '、' + tag : tag)}>{tag}</button>)}
          </div>
        </div>}
      </div>
    })}
    {person.confirmed.analysis && <dl className="ppt-comments__analysis">
      <dt>分析判定</dt><dd>{person.confirmed.analysis}</dd>
    </dl>}
    {children}
  </div>
}
