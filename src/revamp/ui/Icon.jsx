import { useState } from 'react'
import './ui.css'

// 共用小圖示：固定尺寸的格子。圖載不到時把圖拿掉，格子大小與旁邊的文字照常，不留破圖框。
// 圖是裝飾時 alt 留空（旁邊有文字）；圖本身承載意思時呼叫端要給 alt。
// 非正方形的圖給 width、height（沒給的那一邊照 size）；有 2 倍圖時給 src2x，像素比 2 的螢幕改載那一張。
export default function Icon({ src, size = 24, alt = '', width = size, height = size, src2x }) {
  const [failedSrc, setFailedSrc] = useState(null)
  const failed = failedSrc === src
  const srcSet = src2x ? `${src} 1x, ${src2x} 2x` : undefined
  return (
    <span className="ppt-icon" style={{ width, height }} aria-hidden={alt ? undefined : 'true'}>
      {!failed && <img src={src} srcSet={srcSet} alt={alt} width={width} height={height} onError={() => setFailedSrc(src)} />}
    </span>
  )
}
