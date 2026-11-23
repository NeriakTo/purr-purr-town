import { useState } from 'react'
import './ui.css'

// 共用小圖示：固定尺寸的格子。圖載不到時把圖拿掉，格子大小與旁邊的文字照常，不留破圖框。
// 圖是裝飾時 alt 留空（旁邊有文字）；圖本身承載意思時呼叫端要給 alt。
export default function Icon({ src, size = 24, alt = '' }) {
  const [failedSrc, setFailedSrc] = useState(null)
  const failed = failedSrc === src
  return (
    <span className="ppt-icon" style={{ width: size, height: size }} aria-hidden={alt ? undefined : 'true'}>
      {!failed && <img src={src} alt={alt} width={size} height={size} onError={() => setFailedSrc(src)} />}
    </span>
  )
}
