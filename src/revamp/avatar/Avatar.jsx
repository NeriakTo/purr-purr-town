import { useState } from 'react'
import { assertAvatarSize, parseAvatarKey } from './catalog.js'
import { avatarImageUrls } from './image-urls.js'
import './avatar.css'

// 像素比 1.5 以上載 2 倍的圖，其他載 1 倍的圖（舊版 Safari 認得的是 -webkit- 那一種寫法）。
const HIGH_DENSITY = '(min-resolution: 1.5dppx), (-webkit-min-device-pixel-ratio: 1.5)'

// 頭像格：固定尺寸、淺海色底，不可點。value 是村民的頭像欄位（v2:<圖檔鍵>）。
// 頭像欄位是空的、認不得，或圖載不到時，只留同尺寸的空格：沒有圖、沒有字、沒有破圖。
// 圖是裝飾，替代文字留空，名稱由旁邊的姓名負責；單獨出現、旁邊沒有姓名時才給 label，名稱掛在格子上。
// size 只能是尺寸表裡的值，其他值丟錯。
export default function Avatar({ value, size = 40, displaySize = size, preferHighDensity = false, label }) {
  assertAvatarSize(size)
  const key = parseAvatarKey(value)
  const urls = key === null ? null : avatarImageUrls(key, size)
  const [failedSrc, setFailedSrc] = useState(null)
  const showImage = urls !== null && failedSrc !== urls.x1
  const named = typeof label === 'string' && label !== ''

  return (
    <span
      className="ppt-avatar"
      style={{ width: displaySize, height: displaySize }}
      data-avatar={key ?? undefined}
      role={named ? 'img' : undefined}
      aria-label={named ? label : undefined}
      aria-hidden={named ? undefined : 'true'}
    >
      {showImage && (
        <picture>
          <source media={preferHighDensity ? undefined : HIGH_DENSITY} srcSet={urls.x2} />
          <img
            src={urls.x1}
            alt=""
            width={size}
            height={size}
            decoding="async"
            draggable={false}
            onError={() => setFailedSrc(urls.x1)}
          />
        </picture>
      )}
    </span>
  )
}
