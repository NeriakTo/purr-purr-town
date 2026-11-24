import { LINE_ICONS } from './line-icons.js'

// 線條圖示：16×16、線寬 2、顏色跟著字（currentColor）。圖示一律對螢幕閱讀器隱藏，意思由旁邊的字或名稱承載。
// 顯示尺寸由呼叫端的樣式決定（例如卡片標記裡是 12×12）。表裡是固定的字串，不含任何外部輸入。
export default function LineIcon({ name, className = '' }) {
  const markup = LINE_ICONS[name]
  if (markup === undefined) throw new TypeError(`沒有這個線條圖示：${name}`)
  return (
    <svg
      className={className ? `ppt-line-icon ${className}` : 'ppt-line-icon'}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  )
}
