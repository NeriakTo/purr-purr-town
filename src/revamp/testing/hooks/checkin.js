import { appStore } from '../../app/app-store.js'
import { subscribeCheckinEvents } from '../../checkin/checkin-events.js'
import { readCheckin } from '../../checkin/checkin-storage.js'

export const name = 'checkin'

export function create() {
  const events = new Map()
  let handoffs = []
  let previousScope = null
  appStore.subscribe(() => {
    const scope = appStore.getState().scope
    if (!previousScope || previousScope === scope) {
      previousScope = scope
      return
    }
    previousScope = scope
    events.clear()
    handoffs = []
  })
  subscribeCheckinEvents(event => {
    if (event.kind === 'completed') {
      handoffs.push(event)
      return
    }
    events.set(event.id, event)
  })
  return Object.freeze({
    events: () => [...events.values()].map(({ locate, ...event }) => ({ ...event, locatable: typeof locate === 'function' })),
    handoffs: () => handoffs,
    async drafts() {
      const { db, scope } = appStore.getState()
      const { drafts } = await readCheckin(db, scope)
      return [...drafts.values()].map(({ taskId, generation, marks, excludedGroups, changes, choice }) =>
        ({ taskId, generation, marks: [...marks], excludedGroups: [...excludedGroups], changes: [...changes.keys()], choice }))
    },
  })
}
