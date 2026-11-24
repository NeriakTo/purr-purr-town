import Avatar from '../../avatar/Avatar.jsx'
import { AVATAR_CATALOG } from '../../avatar/catalog.js'
import './avatar-sheet.css'

// 頭像總表（只供測試，不是產品畫面）：50 種在 40 見方依名單順序排開，每格下面寫中文名；
// 最後兩格是「沒有頭像」的樣子：頭像欄位是空值、頭像欄位是認不得的代號。
const EMPTY_SAMPLES = [
  { item: 'none', value: null, caption: '空值' },
  { item: 'unknown', value: 'v2:turtle', caption: '認不得' },
]

export default function AvatarSheet() {
  return (
    <ul className="ppt-avatar-sheet" data-avatar-sheet="">
      {AVATAR_CATALOG.map(({ key, name }) => (
        <li key={key} className="ppt-avatar-sheet__item" data-sheet-item={key}>
          <Avatar value={`v2:${key}`} />
          <span className="ppt-avatar-sheet__caption">{name}</span>
        </li>
      ))}
      {EMPTY_SAMPLES.map(({ item, value, caption }) => (
        <li key={item} className="ppt-avatar-sheet__item" data-sheet-item={item}>
          <Avatar value={value} />
          <span className="ppt-avatar-sheet__caption">{caption}</span>
        </li>
      ))}
    </ul>
  )
}
