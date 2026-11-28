import { useState } from 'react'

export default function MapArtwork({ src, size: [width, height], plaza = false }) {
  const [status, setStatus] = useState('loading')
  if (status === 'failed') return null

  const shadowWidth = Math.round(width * 0.8)
  const contactWidth = Math.round(width * 1.04)
  const contactHeight = Math.max(4, Math.min(8, Math.round(width * 0.1)))

  return (
    <span className={plaza ? 'ppt-town-plaza-art' : 'ppt-town-building-art'} aria-hidden="true">
      {!plaza && status === 'loaded' && (
        <>
          <span className="ppt-town-shadow ppt-town-shadow--cast" aria-hidden="true" style={{
            width: shadowWidth,
            height: Math.max(4, Math.round(height * 0.27 + width * 0.25)),
            marginLeft: -shadowWidth / 2,
          }} />
          <span className="ppt-town-shadow ppt-town-shadow--contact" aria-hidden="true" style={{
            width: contactWidth, height: contactHeight,
            marginLeft: 1 - contactWidth / 2, bottom: -contactHeight / 2,
          }} />
        </>
      )}
      <img
        className="ppt-town-art-image"
        alt=""
        width={width}
        height={height}
        decoding="async"
        onLoad={() => setStatus('loaded')}
        onError={() => setStatus('failed')}
        src={src}
      />
    </span>
  )
}
