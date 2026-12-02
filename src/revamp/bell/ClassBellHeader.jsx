import { useState } from 'react'
import { useAppState } from '../app/use-app.js'
import { dialogStack } from '../app/dialog-stack.js'
import { useConfirmation } from '../confirmation/confirmation-data.js'
import { openConfirmation } from '../confirmation/open-confirmation.js'
import { buildBellModel } from './bell-model.js'
import { useBellSource } from './bell-source.js'
import Bell from './Bell.jsx'

export default function ClassBellHeader({ header, scope, ...props }) {
  const Header = header
  const source = useBellSource()
  const { db } = useAppState()
  const active = source?.scope.accountId === scope.accountId && source.scope.classId === scope.classId ? source : null
  const { model } = useConfirmation(scope) ?? {}
  const student = model?.count ?? 0
  const [retained, setRetained] = useState(false)
  const official = buildBellModel(scope, { student })
  const bell = active ? <Bell model={active.model} onTarget={active.onTarget} /> :
    (student > 0 || retained) && <Bell model={official}
      onOpenChange={open => { if (open) setRetained(true) }}
      onTriggerBlur={event => {
        const related = event.relatedTarget
        if (!dialogStack.getStack().length && !related?.closest('.ppt-bell__panel')) setRetained(false)
      }}
      onOutside={() => setRetained(false)}
      onTarget={(row, opener) => { if (row.kind === 'student') openConfirmation(opener) }} />
  return (
    <>
      <Header {...props} bell={bell || null} />
      {(db || active) && <div className="ppt-bell__live" role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions">
        {active ? active.announcements.map(({ id, text }) => <div key={id}>{text}</div>)
          : student > 0 && <div key={student}>{official.rows[0].text}</div>}
      </div>}
    </>
  )
}
