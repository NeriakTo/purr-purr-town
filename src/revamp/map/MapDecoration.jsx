import { useEffect, useState } from 'react'

// 以網址作元件鍵。舊圖即使晚解碼或失敗，也只能更新自己的掛載。
export default function MapDecoration({ src, className, load }) {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let current = true
    load(src).then(image => {
      if (current && image?.naturalWidth) setReady(true)
    })
    return () => { current = false }
  }, [load, src])

  return ready
    ? <img className={className} aria-hidden="true" alt="" src={src} />
    : null
}
