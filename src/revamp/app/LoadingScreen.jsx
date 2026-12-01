import { LoaderCircle, PawPrint } from 'lucide-react'
import './loading-screen.css'

const tracks = [0, 1, 2, 3, 4, 5]

export default function LoadingScreen() {
  return (
    <div className="ppt-loading-screen">
      <div className="ppt-loading-screen__band" aria-hidden="true" />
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
