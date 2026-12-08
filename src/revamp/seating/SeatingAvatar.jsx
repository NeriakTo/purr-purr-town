import { lazy, Suspense } from 'react'

function EmptyAvatar({ displaySize = 28 }) {
  return <span className="ppt-avatar" style={{ width: displaySize, height: displaySize }} aria-hidden="true" />
}

// 頭像可等素材載入，座位表本身必須在斷線後仍能第一次開啟。
const Avatar = lazy(() => import('../avatar/Avatar.jsx').catch(() => ({ default: EmptyAvatar })))

export function SeatingAvatar({ value, displaySize = 28 }) {
  return <Suspense fallback={<EmptyAvatar displaySize={displaySize} />}>
    <Avatar value={value} displaySize={displaySize} preferHighDensity />
  </Suspense>
}
