import { LoaderCircle, PawPrint } from 'lucide-react'
import { bandBackdrop } from '../map/map-decoration.js'
import { useAppState } from './use-app.js'
import './loading-screen.css'

const tracks = [0, 1, 2, 3, 4, 5]
const band = {
  '--ppt-loading-band-standard': `url("${bandBackdrop(false)}")`,
  '--ppt-loading-band-dense': `url("${bandBackdrop(true)}")`,
}

export function LoadingScreen() {
  return (
    <div className="ppt-loading-screen">
      <div className="ppt-loading-screen__band" aria-hidden="true" style={band} />
      <div className="ppt-loading-screen__tracks" aria-hidden="true">
        {tracks.map(step => <PawPrint key={step} />)}
      </div>
      <div className="ppt-loading-screen__scene">
        <div className="ppt-loading-screen__cat" aria-hidden="true">
          <span>🐱</span>
        </div>
        <div className="ppt-loading-screen__status" role="status">
          <LoaderCircle aria-hidden="true" size={22} />
          載入中
        </div>
      </div>
      <div className="ppt-loading-screen__brand">
        <PawPrint aria-hidden="true" size={20} />
        呼嚕嚕小鎮
        <PawPrint aria-hidden="true" size={20} />
      </div>
    </div>
  )
}

export default function LoadingGate({ children }) {
  const { status, enteringClass } = useAppState()
  const loading = status === 'idle' || status === 'loading' || enteringClass
  return (
    <>
      <div className="ppt-loading-gate" inert={loading}>{children}</div>
      {loading && <LoadingScreen />}
    </>
  )
}
