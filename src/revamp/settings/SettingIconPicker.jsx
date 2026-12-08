import { displayEmoji } from '../ui/appearance-icon-text.js'
import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'

const avatars = [
  '🐻', '🐱', '🐶', '🐰', '🦊', '🐼', '🐨', '🐯', '🦁', '🐹',
  '🐭', '🦝', '🐮', '🐸', '🐔', '🐧', '🦉', '🦄', '🐺', '🐴',
  '🦓', '🦒', '🐘', '🦔', '🦦', '🐢', '🦆', '🦅', '🐵', '🦌',
]

const iconLibrary = [
  {
    label: '村民頭像',
    icons: Object.fromEntries(avatars.map(emoji => [emoji, '村民']))
  },
  { label: '管理', icons: { '👑': '班長', '📢': '風紀', '🚩': '路隊', '📋': '點名', '💂': '值日', '⚖️': '公平', '🗣️': '司儀', '🕵️': '督察', '👮': '糾察', '🔔': '鐘聲' } },
  { label: '服務', icons: { '🧹': '衛生', '🚮': '回收', '🍱': '午餐', '🥣': '餐具', '🧼': '洗手', '🧽': '擦拭', '🪣': '拖地', '🤝': '服務', '🚚': '搬運', '🪴': '園藝' } },
  { label: '設施', icons: { '💡': '電燈', '🌬️': '電扇', '🚪': '門窗', '💻': '資訊', '🖱️': '滑鼠', '🔌': '插座', '🔋': '電池', '📺': '螢幕', '📶': '網路', '🌡️': '溫度' } },
  { label: '學藝', icons: { '📖': '學藝', '✍️': '寫作', '🎨': '美工', '🎵': '音樂', '📐': '數學', '🔬': '科學', '🎒': '書包', '💯': '滿分', '📝': '筆記', '✂️': '剪貼' } },
  { label: '生活', icons: { '🦷': '潔牙', '💊': '保健', '🛌': '午休', '👕': '服裝', '💧': '飲水', '👟': '球鞋', '☂️': '雨傘', '🧢': '帽子', '🍱': '便當', '🕰️': '時間' } },
  { label: '獎懲', icons: { '🏆': '獎盃', '🥇': '冠軍', '🌟': '優良', '🎁': '獎品', '🎉': '慶祝', '⚠️': '警告', '🐢': '遲到', '🚫': '禁止', '🤐': '安靜', '❌': '錯誤', '🛑': '停止', '💣': '嚴重' } },
  { label: '教室', icons: { '🖥️': '電腦', '📖': '講桌', '🚪': '門', '🪟': '窗戶', '🗑️': '垃圾桶', '🧹': '掃具', '📚': '書櫃', '🗄️': '櫃子', '📦': '收納箱', '🪑': '椅子','👨‍🏫': '男老師','👩‍🏫': '女老師','📝':'老師桌' } },
]

export function SettingIconPicker({ value, onSelect, close }) {
  const reason = useClassWritePolicy()?.reason
  const [custom, setCustom] = useState('')
  const valid = /^\p{Emoji}(?:\p{Emoji}|\u200d|\uFE0F|\u20E3)*$/u.test(custom)
    && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(custom)
  function choose(icon) {
    if (reason) return
    onSelect(icon)
    close()
  }
  return <div className="ppt-settings-child">
    {iconLibrary.map(({ label, icons }) => <section className="ppt-settings__section" key={label}>
      <h3>{label}</h3>
      <div className="ppt-settings__actions">
        {Object.entries(icons).map(([icon, name]) => <button type="button" className="ppt-button" key={icon}
          disabled={Boolean(reason)} aria-label={name} aria-pressed={displayEmoji(value) === icon} onClick={() => choose(icon)}>{icon}</button>)}
      </div>
    </section>)}
    <label>自訂 Emoji
      <input value={custom} disabled={Boolean(reason)} onChange={event => setCustom(event.target.value)} maxLength={32} />
    </label>
    {reason && <p role="status">{reason}</p>}
    <NestedActions>
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={!valid || Boolean(reason)} onClick={() => choose(custom)}>確定</NestedButton>
    </NestedActions>
  </div>
}
