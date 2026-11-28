import { useBellSource } from './bell-source.js'
import Bell from './Bell.jsx'

export default function ClassBellHeader({ header, scope, ...props }) {
  const Header = header
  const source = useBellSource()
  const active = source?.scope.accountId === scope.accountId && source.scope.classId === scope.classId ? source : null
  return (
    <>
      <Header {...props} bell={active && <Bell model={active.model} onTarget={active.onTarget} />} />
      <div className="ppt-bell__live" role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions">
        {active?.announcements.map(({ id, text }) => <div key={id}>{text}</div>)}
      </div>
    </>
  )
}
