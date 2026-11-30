import { lazy, Suspense } from 'react'

function EmptyAvatar() {
  return <span className="ppt-avatar" style={{ width: 40, height: 40 }} aria-hidden="true" />
}

// 頭像可等素材載入，座位表本身必須在斷線後仍能第一次開啟。
const Avatar = lazy(() => import('../avatar/Avatar.jsx').catch(() => ({ default: EmptyAvatar })))

export function SeatingAvatar({ value }) {
  return <Suspense fallback={<EmptyAvatar />}>
    <Avatar value={value} />
  </Suspense>
}
